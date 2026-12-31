import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, type RequestDetail } from '../lib/api';
import type { Theme } from '../lib/theme';
import { Button, buttonClass } from './primitives';
import { TracePath } from './TracePath';

interface Step { path: string; target: string; title: string; body: ReactNode; extra?: ReactNode }

const STEPS: Step[] = [
  {
    path: '/app', target: 'spend', title: 'Start with the bill.',
    body: 'What the last day cost, how many requests that bought, and how long people waited. If Conduit doesn’t know a price it says so, and never counts it as zero.',
  },
  {
    path: '/app', target: 'flow', title: 'Then follow the pipes.',
    body: 'Wider means more requests. Yellow came from cache and cost nothing. Blue was answered by the first provider. Pink went to the standby. Red got no answer.',
  },
  {
    path: '/app', target: 'time', title: 'See when it happened.',
    body: 'The same requests, hour by hour. The bars underneath show how long the slowest ones took.',
  },
  {
    path: '/app/requests', target: 'requests', title: 'Look up any request.',
    body: 'Failures are written down too. After the tour, open any row to see where its time and its money went.',
  },
  {
    path: '/app/requests', target: 'requests', title: 'This one was rescued.',
    body: 'The first provider failed, so Conduit asked the standby. The app that sent it got its answer and never saw the failure.',
    extra: <Rescued />,
  },
  {
    path: '/app/keys', target: 'keys', title: 'Give every app its own key.',
    body: 'Then you can see who is spending what, and cut one off without touching the others. That’s the whole tour.',
  },
];

const linkTo = (step: number): string => `${STEPS[step - 1]!.path}?tour=${step}`;

/**
 * A guided walk through the demo account. The step lives in the address, so Back
 * and refresh work, and going anywhere else simply ends the tour. Nothing is
 * blocked while it runs: the page underneath can still be used.
 */
export function Tour({ step, theme }: { step: number; theme: Theme }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const current = STEPS[step - 1];
  const target = current?.target;
  const here = current?.path === pathname;
  const end = useCallback(() => navigate(pathname, { replace: true }), [navigate, pathname]);

  useEffect(() => {
    if (!here) return;
    heading.current?.focus({ preventScroll: true });
    let frame = 0;
    let scrolled = false;
    // The part being shown may still be loading, and moves with the page.
    const follow = (): void => {
      const box = document.querySelector(`[data-tour="${target}"]`)?.getBoundingClientRect();
      const el = ring.current;
      if (el !== null) {
        el.hidden = box === undefined;
        if (box !== undefined) {
          Object.assign(el.style, {
            left: `${Math.max(box.left - 14, 4)}px`, top: `${box.top - 14}px`,
            width: `${Math.min(box.right + 14, document.documentElement.clientWidth - 4) - Math.max(box.left - 14, 4)}px`,
            height: `${box.height + 28}px`,
          });
        }
      }
      if (box !== undefined && !scrolled) {
        scrolled = true;
        const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
        window.scrollTo({ top: window.scrollY + box.top - 32, behavior: smooth ? 'smooth' : 'instant' });
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(frame);
  }, [here, target, step]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // An open request handles Escape itself.
      if (e.key === 'Escape' && document.querySelector('dialog[open]') === null) end();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [end]);

  if (current === undefined || !here) return <Navigate to={pathname} replace />;
  const last = step === STEPS.length;

  return (
    <>
      <div ref={ring} hidden aria-hidden="true"
        className="fixed z-20 rounded-2xl pointer-events-none border-[3px] border-cache shadow-[0_0_0_200vmax_rgb(4_20_16/0.62)]" />
      <section role="dialog" aria-label="Tour" className={`${theme === 'dark' ? 'on-pale' : 'on-pine'} fixed z-30 bottom-3 sm:bottom-6 inset-x-3 sm:inset-x-0 mx-auto max-w-[36rem] max-h-[70dvh] overflow-y-auto rounded-xl p-5 sm:p-7 shadow-2xl`}>
        <div className="flex items-center gap-4">
          <div className="flex-1 flex gap-1.5" role="img" aria-label={`Step ${step} of ${STEPS.length}`}>
            {STEPS.map((s, i) => <span key={s.title} className={`h-2.5 flex-1 rounded-full ${i < step ? 'bg-cache' : 'bg-surface-2'}`} />)}
          </div>
          <button type="button" onClick={end} className="h-11 -my-2 text-[15px] font-semibold underline-offset-4 hover:underline">End tour</button>
        </div>
        <h2 ref={heading} tabIndex={-1} className="sign text-[28px] sm:text-[32px] mt-4 outline-none">{current.title}</h2>
        <p className="mt-2.5 text-ink-soft">{current.body}</p>
        {current.extra}
        <div className="mt-5 flex flex-wrap items-center gap-3">
          {last ? <Link to="/signup" className={buttonClass('primary')}>Create your own account</Link>
            : <Button variant="primary" onClick={() => navigate(linkTo(step + 1))}>Next</Button>}
          {last && <Button onClick={end}>Keep looking around</Button>}
          {step > 1 && <Button onClick={() => navigate(linkTo(step - 1))}>Back</Button>}
        </div>
      </section>
    </>
  );
}

/** The latest request in this account that failed over, not an illustration of one. */
function Rescued() {
  const [found, setFound] = useState<RequestDetail | null>(null);
  useEffect(() => {
    let stale = false;
    const find = async (): Promise<void> => {
      const { data } = await api.requests({ status: 'SUCCESS', provider: 'demo-cloud-standby', limit: '50' });
      const row = data.find((r) => r.retry_count > 0);
      const detail = row === undefined ? null : await api.request(row.id);
      if (!stale) setFound(detail);
    };
    find().catch(() => { /* the words stand on their own */ });
    return () => { stale = true; };
  }, []);
  if (found === null) return null;
  return (
    <div className="mt-5 text-[15px]">
      <TracePath attempts={found.attempts} overheadMs={Math.max(found.latency_ms - (found.upstream_ms ?? 0), 0)} />
    </div>
  );
}

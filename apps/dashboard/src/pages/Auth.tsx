import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, wake } from '../lib/api';
import { bend } from '../lib/pipes';
import { useWaiting, WAKING } from '../lib/useWaiting';
import { useSize } from '../lib/useSize';
import { Button, Field } from '../components/primitives';
import { DemoButton } from '../components/DemoButton';
import { Mark } from '../components/Mark';

export function Auth({ mode }: { mode: 'login' | 'signup' }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [orgName, setOrgName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const login = mode === 'login';

  const waiting = useWaiting(busy);
  useEffect(() => { wake().catch(() => { /* said when they submit */ }); }, []);

  const submit = async (): Promise<void> => {
    setBusy(true); setError(null);
    try {
      await wake();
      if (login) await api.login(email, password);
      else await api.signup(email, password, orgName);
      navigate('/app');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-dvh grid lg:grid-cols-[minmax(26rem,1fr)_1.35fr]">
      <main className="px-6 sm:px-12 py-6 flex flex-col">
        <Link to="/" className="flex items-center gap-2.5 h-11 self-start"><Mark /><span className="sign text-[24px] pt-1">Conduit</span></Link>
        <div className="flex-1 flex flex-col justify-center w-full max-w-[25rem] py-12">
          <h1 className="sign text-[clamp(2.5rem,5vw,3.5rem)] mb-9">{login ? 'Welcome back.' : 'Create your account.'}</h1>
          <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            {!login && <Field label="Organization" value={orgName} onChange={setOrgName} autoComplete="organization" required />}
            <Field label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" required />
            <Field
              label="Password" type="password" value={password} onChange={setPassword} required
              autoComplete={login ? 'current-password' : 'new-password'}
              {...(login ? {} : { hint: 'At least 10 characters' })}
            />
            {waiting && <p role="status" className="text-ink-soft">{WAKING}</p>}
            {error !== null && <p className="font-semibold text-failed-ink" role="alert">{error}</p>}
            <div className="mt-2 [&>button]:w-full">
              <Button type="submit" variant="primary" disabled={busy}>
                {login ? (busy ? 'Signing in…' : 'Sign in') : busy ? 'Creating…' : 'Create account'}
              </Button>
            </div>
          </form>
          <p className="mt-7 text-ink-soft">
            {login ? 'New here? ' : 'Already have one? '}
            <Link to={login ? '/signup' : '/login'} className="font-bold text-ink underline underline-offset-4 decoration-2">
              {login ? 'Create an account' : 'Sign in'}
            </Link>
          </p>
          <div className="mt-9 pt-7 border-t border-rule flex items-center justify-between gap-4">
            <p className="text-ink-soft">Only looking around?</p>
            <DemoButton variant="quiet" />
          </div>
        </div>
      </main>
      <Pipework />
    </div>
  );
}

/** Pipes running off every edge. Decoration, but drawn from the same parts. */
function Pipework() {
  const [ref, { width: w, height: h }] = useSize<HTMLDivElement>();
  const s = Math.min(w, h) / 7.5;
  const runs = [
    { c: 'var(--color-primary)', d: bend([[-s, h * 0.2], [w * 0.42, h * 0.2], [w * 0.42, h * 0.62], [w + s, h * 0.62]], s * 1.3) },
    { c: 'var(--color-standby)', d: bend([[w * 0.72, -s], [w * 0.72, h * 0.36], [w * 0.16, h * 0.36], [w * 0.16, h + s]], s * 1.3) },
    { c: 'var(--color-cache)', d: bend([[w * 0.42, h + s], [w * 0.42, h * 0.84], [w * 0.88, h * 0.84], [w * 0.88, -s]], s * 1.3) },
  ];
  return (
    <div ref={ref} className="hidden lg:block bg-surface relative overflow-hidden" aria-hidden="true">
      {w > 0 && (
        <svg width={w} height={h} className="absolute inset-0">
          {runs.map((r, i) => (
            <g key={i} fill="none">
              <path d={r.d} stroke="var(--color-surface)" strokeWidth={s + 22} pathLength={1} className="laid" style={{ animationDelay: `${i * 160}ms` }} />
              <path d={r.d} stroke={r.c} strokeWidth={s} pathLength={1} className="laid" style={{ animationDelay: `${i * 160}ms` }} />
              <path d={r.d} stroke="var(--color-on-pipe)" strokeWidth={s / 6} className="flowing" style={{ strokeDasharray: '0 44', animationDuration: '1.8s' }} />
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}

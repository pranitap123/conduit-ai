import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bend, type Point } from '../lib/pipes';
import { useSize } from '../lib/useSize';
import { Mark } from './Mark';

/**
 * A working model of the gateway that you can break.
 *
 * It follows the real rules (ADR-010): a request that fails on the primary goes
 * to the standby; after three failures in a row the primary is skipped, then
 * tried again after a cool-down. Only the clock differs: the real cool-down is
 * 30 seconds, which is too long to stand and watch.
 */
const THRESHOLD = 3;
const COOLDOWN_MS = 5_000;
const SPAWN_MS = 430;
const CACHE_SHARE = 0.24;
const POOL = 48;
const PIPE = 38;
const GAP = 58;

type Lane = 'cache' | 'primary' | 'standby';
type Provider = 'primary' | 'standby';

interface Packet {
  el: SVGCircleElement;
  live: boolean;
  lane: 'inlet' | Lane;
  at: number;
  back: boolean;
  tried: Provider[];
}

interface Layout {
  vertical: boolean;
  gate: { x: number; y: number; w: number; h: number };
  paths: Record<'inlet' | Lane, string>;
  ends: Record<Lane, Point>;
  block: { w: number; h: number };
}

/** Laid out along (u) and across (v) the flow, then turned on its side for phones. */
function layout(width: number, height: number): Layout {
  const vertical = width < 760;
  const along = vertical ? height : width;
  const across = vertical ? width : height;
  const P = (u: number, v: number): Point => (vertical ? [v, u] : [u, v]);

  const block = vertical ? { w: (width - 52) / 3, h: 104 } : { w: Math.min(250, width * 0.23), h: 104 };
  const blockAlong = vertical ? block.h : block.w;
  const gateAlong = vertical ? 92 : 132;
  const gateAcross = vertical ? 176 : 190;
  const gateU = vertical ? 74 : along * (width < 1000 ? 0.2 : 0.32);
  const mid = across / 2;
  const endU = along - blockAlong - GAP - (vertical ? 4 : 40);
  const laneV = vertical
    ? [block.w / 2 + 16, mid, across - block.w / 2 - 16]
    : [block.h / 2 + 4, mid, across - block.h / 2 - 24];
  const out = gateU + gateAlong;
  const turn = out + (vertical ? 44 : Math.min(120, (endU - out) * 0.5));
  const spread = PIPE + 14;

  const branch = (v: number, offset: number): string => bend(
    offset === 0 ? [P(out - 8, mid), P(endU, v)]
      : [P(out - 8, mid + offset), P(turn, mid + offset), P(turn, v), P(endU, v)], 46);

  const [gx, gy] = P(gateU, mid - gateAcross / 2);
  return {
    vertical, block,
    gate: { x: gx, y: gy, w: vertical ? gateAcross : gateAlong, h: vertical ? gateAlong : gateAcross },
    paths: {
      inlet: bend([P(-30, mid), P(gateU + 8, mid)], 0),
      cache: branch(laneV[0]!, -spread),
      primary: branch(laneV[1]!, 0),
      standby: branch(laneV[2]!, spread),
    },
    ends: { cache: P(endU, laneV[0]!), primary: P(endU, laneV[1]!), standby: P(endU, laneV[2]!) },
  };
}

const COLOUR: Record<Lane, string> = {
  cache: 'var(--color-cache)', primary: 'var(--color-primary)', standby: 'var(--color-standby)',
};
const LANES: Lane[] = ['cache', 'primary', 'standby'];

export function PipeDemo() {
  const [ref, { width, height }] = useSize<HTMLDivElement>();
  const geo = useMemo(() => (width === 0 ? null : layout(width, height)), [width, height]);

  const [plugged, setPlugged] = useState<Record<Provider, boolean>>({ primary: true, standby: true });
  const [tally, setTally] = useState({ answered: 0, rerouted: 0, failed: 0, skipping: false });
  const pluggedRef = useRef(plugged);
  const touched = useRef(false);
  const paths = useRef<Partial<Record<'inlet' | Lane, SVGPathElement>>>({});
  const dots = useRef<SVGGElement>(null);

  const set = useCallback((p: Provider, on: boolean) => {
    pluggedRef.current = { ...pluggedRef.current, [p]: on };
    setPlugged(pluggedRef.current);
  }, []);

  // Pull the plug once by itself, so the point is made to someone who only looks.
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const act = (on: boolean) => () => { if (!touched.current) set('primary', on); };
    const off = setTimeout(act(false), 3_200);
    const on = setTimeout(act(true), 10_500);
    return () => { clearTimeout(off); clearTimeout(on); };
  }, [set]);

  useEffect(() => {
    const group = dots.current;
    if (geo === null || group === null) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const packets: Packet[] = Array.from(group.children, (el) => ({
      el: el as SVGCircleElement, live: false, lane: 'inlet', at: 0, back: false, tried: [],
    }));
    const lengths = new Map<string, number>();
    const lengthOf = (lane: 'inlet' | Lane): number => {
      const known = lengths.get(lane);
      if (known !== undefined) return known;
      const l = paths.current[lane]?.getTotalLength() ?? 0;
      lengths.set(lane, l);
      return l;
    };

    const health = { primary: { fails: 0, at: 0 }, standby: { fails: 0, at: 0 } };
    const down = (p: Provider, now: number): boolean =>
      health[p].fails >= THRESHOLD && now - health[p].at < COOLDOWN_MS;
    const speed = geo.vertical ? 0.23 : 0.42; // px per ms
    let answered = 0, rerouted = 0, failed = 0;
    let last = performance.now(), nextSpawn = 0, nextTally = 0, frame = 0, visible = true;

    const retire = (p: Packet): void => { p.live = false; p.el.style.opacity = '0'; };

    /** At the gateway: choose the next provider, exactly as ProviderHealth.order does. */
    const route = (p: Packet, now: number): void => {
      const order: Provider[] = down('primary', now) && !down('standby', now) ? ['standby', 'primary'] : ['primary', 'standby'];
      const next = order.find((x) => !p.tried.includes(x));
      p.back = false;
      p.at = 0;
      if (next === undefined) { failed += 1; retire(p); return; }
      p.tried.push(next);
      p.lane = next;
      p.el.style.fill = 'var(--packet)';
    };

    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick);
      const dt = Math.min(now - last, 50); // a background tab must not fast-forward
      last = now;
      if (!visible) return;

      if (now >= nextSpawn) {
        nextSpawn = now + SPAWN_MS * (0.65 + Math.random() * 0.7);
        const p = packets.find((x) => !x.live);
        if (p !== undefined) {
          Object.assign(p, { live: true, lane: 'inlet', at: 0, back: false, tried: [] });
          p.el.style.opacity = '1';
          p.el.style.fill = 'var(--packet)';
        }
      }

      for (const p of packets) {
        if (!p.live) continue;
        const total = lengthOf(p.lane);
        p.at += dt * speed * (p.back ? 1.5 : 1);
        if (p.at >= total) {
          if (p.lane === 'inlet') {
            if (Math.random() < CACHE_SHARE) { p.lane = 'cache'; p.at = 0; } else route(p, now);
          } else if (p.back) {
            route(p, now);
          } else if (p.lane === 'cache' || pluggedRef.current[p.lane]) {
            answered += 1;
            if (p.lane !== 'cache') { health[p.lane].fails = 0; if (p.tried.length > 1) rerouted += 1; }
            retire(p);
          } else {
            health[p.lane].fails += 1;
            health[p.lane].at = now;
            p.back = true;
            p.at = 0;
            p.el.style.fill = 'var(--color-failed)';
          }
          if (!p.live) continue;
        }
        const len = lengthOf(p.lane);
        const at = p.back ? len - p.at : p.at;
        const pt = paths.current[p.lane]?.getPointAtLength(Math.max(0, Math.min(len, at)));
        if (pt !== undefined) p.el.setAttribute('transform', `translate(${pt.x} ${pt.y})`);
      }

      if (now >= nextTally) {
        nextTally = now + 200;
        setTally({ answered, rerouted, failed, skipping: down('primary', now) && !pluggedRef.current.primary });
      }
    };
    frame = requestAnimationFrame(tick);

    const observer = new IntersectionObserver(([e]) => { visible = e?.isIntersecting ?? true; });
    observer.observe(group.ownerSVGElement!);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [geo]);

  const status = !plugged.primary && !plugged.standby
    ? 'Both providers are unplugged. Only cached answers get through.'
    : !plugged.primary
      ? tally.skipping
        ? 'Conduit has stopped trying the primary. It checks again shortly.'
        : 'Primary unplugged. Requests bounce off it and go to the standby.'
      : !plugged.standby ? 'Standby unplugged. The primary carries on alone.'
      : 'Both providers are up. Unplug one.';

  return (
    <div className="flex-1 flex flex-col [--packet:#f3f6ee]">
      <div ref={ref} className="relative flex-1 min-h-[520px] md:min-h-[400px] overflow-hidden">
        {geo !== null && (
          <>
            <svg width={width} height={height} className="absolute inset-0" aria-hidden="true">
              <Tube d={geo.paths.inlet} colour="var(--color-ink)" />
              {LANES.map((lane) => (
                <g key={lane}>
                  <Tube d={geo.paths[lane]} colour={COLOUR[lane]} />
                  <Flange at={geo.ends[lane]} vertical={geo.vertical} colour={COLOUR[lane]} />
                </g>
              ))}
              {(['inlet', ...LANES] as const).map((lane) => (
                <path key={lane} d={geo.paths[lane]} fill="none" stroke="none"
                  ref={(el) => { if (el !== null) paths.current[lane] = el; }} />
              ))}
              <g ref={dots}>
                {Array.from({ length: POOL }, (_, i) => <circle key={i} r="7.5" style={{ opacity: 0 }} />)}
              </g>
            </svg>

            <div
              className="absolute bg-ink text-bg rounded-xl flex flex-col items-center justify-center gap-1.5"
              style={{ left: geo.gate.x, top: geo.gate.y, width: geo.gate.w, height: geo.gate.h }}
            >
              <Mark size={geo.vertical ? 34 : 44} />
              <span className="sign text-[22px] pt-1">Conduit</span>
            </div>

            <Plug geo={geo} lane="cache" on title="Cache" note="Seen it before" />
            {(['primary', 'standby'] as const).map((p) => (
              <Plug
                key={p} geo={geo} lane={p} on={plugged[p]}
                title={p === 'primary' ? 'Primary' : 'Standby'}
                note={plugged[p] ? 'Unplug' : 'Plug back in'}
                onToggle={() => { touched.current = true; set(p, !plugged[p]); }}
              />
            ))}
          </>
        )}
      </div>

      <div className="px-5 sm:px-10 py-5 flex flex-col lg:flex-row lg:items-center gap-x-10 gap-y-3 bg-surface">
        <p className="font-bold text-[18px] lg:flex-1 min-h-[1.5em]" role="status">{status}</p>
        <dl className="flex gap-4 sm:gap-9 num">
          <Count label="answered" value={tally.answered} />
          <Count label="rerouted" value={tally.rerouted} />
          <Count label="failed" value={tally.failed} />
        </dl>
        <p className="text-[14px] text-ink-faint">A simulation, running in your browser</p>
      </div>
    </div>
  );
}

function Tube({ d, colour }: { d: string; colour: string }) {
  return (
    <>
      <path d={d} fill="none" stroke={colour} strokeWidth={PIPE} pathLength={1} className="laid" />
      <path d={d} fill="none" stroke="var(--color-bg)" strokeWidth={PIPE - 14} pathLength={1} className="laid" />
    </>
  );
}

function Flange({ at: [x, y], vertical, colour }: { at: Point; vertical: boolean; colour: string }) {
  const across = PIPE + 18, along = 12;
  const w = vertical ? across : along, h = vertical ? along : across;
  return <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx="3" fill={colour} />;
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex items-baseline gap-2">
      <dd className="sign text-[26px] sm:min-w-[1.2em] sm:text-right">{value}</dd>
      <dt className="text-ink-soft">{label}</dt>
    </div>
  );
}

/** What a pipe runs into. A provider's comes away from the pipe when unplugged. */
function Plug({ geo, lane, on, title, note, onToggle }: {
  geo: Layout; lane: Lane; on: boolean; title: string; note: string; onToggle?: () => void;
}) {
  const [x, y] = geo.ends[lane];
  const shift = on ? 6 : GAP - 8;
  const style = {
    width: geo.block.w, height: geo.block.h,
    left: geo.vertical ? x - geo.block.w / 2 : x,
    top: geo.vertical ? y : y - geo.block.h / 2,
    transform: geo.vertical ? `translateY(${shift}px)` : `translateX(${shift}px)`,
    backgroundColor: on ? COLOUR[lane] : 'var(--color-surface-2)',
    color: on ? 'var(--color-on-pipe)' : 'var(--color-ink)',
  };
  const cls = 'absolute rounded-xl px-2.5 sm:px-6 flex flex-col justify-center text-left transition-[transform,background-color,color] duration-500 ease-[cubic-bezier(0.3,1.6,0.5,1)]';
  const body = (
    <>
      <span className="sign text-[19px] sm:text-[30px]">{title}</span>
      <span className="text-[13px] sm:text-[16px] font-semibold leading-tight mt-1">{note}</span>
    </>
  );
  if (onToggle === undefined) return <div className={cls} style={style}>{body}</div>;
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={`${title} provider`} onClick={onToggle}
      className={`${cls} group [&>span:last-child]:underline [&>span:last-child]:underline-offset-4 [&>span:last-child]:decoration-2`} style={style}>
      {body}
    </button>
  );
}

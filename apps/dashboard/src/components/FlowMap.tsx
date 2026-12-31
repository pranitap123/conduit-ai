import type { TrafficRoutes } from '../lib/api';
import { formatPercent, STATUS_LABEL } from '../lib/format';
import { bend, providerPipe, type Point } from '../lib/pipes';
import { useSize } from '../lib/useSize';
import { Mark } from './Mark';

interface Branch { key: string; name: string; note: string; count: number; colour: string }

function branches(r: TrafficRoutes): Branch[] {
  const stopped = r.stopped.reduce((n, s) => n + s.requests, 0);
  return [
    { key: 'cache', name: 'Cache', note: 'no provider needed', count: r.cached, colour: 'var(--color-cache)' },
    ...r.providers.map((p) => ({
      key: p.provider, name: p.provider, count: p.served, colour: providerPipe(p.provider),
      note: p.failedOver > 0 ? `${p.failedOver} rescued from another provider` : 'answered first time',
    })),
    {
      key: 'stopped', name: 'No answer', count: stopped, colour: 'var(--color-failed)',
      note: r.stopped.map((s) => `${s.requests} ${(STATUS_LABEL[s.status] ?? s.status).toLowerCase()}`).join(', '),
    },
  ].filter((b) => b.count > 0);
}

/**
 * Every request in the window, drawn as the pipe it went down. Pipe width is
 * the share of traffic, except that nothing is thinner than MIN: one failed
 * request in ten thousand is exactly the one worth seeing.
 */
const MIN = 9;

export function FlowMap({ routes }: { routes: TrafficRoutes }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const list = branches(routes);
  const total = list.reduce((n, b) => n + b.count, 0);
  const narrow = width < 640;

  const row = narrow ? 84 : 98;
  const height = Math.max(list.length * row, 250);
  const full = narrow ? 84 : 150;
  const widths = list.map((b) => Math.max(MIN, (b.count / total) * full));
  const gapBetween = 6;
  const trunk = widths.reduce((n, w) => n + w, 0) + gapBetween * (list.length - 1);
  const mid = height / 2;

  const gateX = narrow ? 34 : Math.max(150, width * 0.2);
  const gateW = narrow ? 48 : 92;
  const labelW = narrow ? 152 : 290;
  const endX = width - labelW;
  const out = gateX + gateW;

  const starts = widths.map((w, i) => mid - trunk / 2 + w / 2
    + widths.slice(0, i).reduce((n, v) => n + v + gapBetween, 0));
  const targets = list.map((_, i) => (height / list.length) * (i + 0.5));

  // Pipes going up turn in order and pipes going down in reverse, so none cross.
  const turnFrom = out + (narrow ? 14 : 50);
  const up = list.map((_, i) => i).filter((i) => targets[i]! < starts[i]!);
  const downward = list.map((_, i) => i).filter((i) => targets[i]! >= starts[i]!).reverse();
  const turns: number[] = [];
  for (const group of [up, downward]) {
    let x = turnFrom;
    for (const i of group) { turns[i] = x + widths[i]! / 2; x += widths[i]! + (narrow ? 5 : 12); }
  }

  const lean = Math.min(Math.max(...widths) * 1.8, endX - turnFrom - 10);

  const summary = list.map((b) => `${b.name}: ${b.count} (${formatPercent(b.count / total)})`).join('; ');

  return (
    <div ref={ref} className="relative" style={{ height }} role="img" aria-label={`Where ${total} requests went. ${summary}`}>
      {width > 0 && (
        <>
          <svg width={width} height={height} className="absolute inset-0 overflow-visible">
            {/* The trunk runs in from the edge of the page. */}
            <path d={`M-2000 ${mid}H${gateX + 8}`} stroke="var(--color-ink)" strokeWidth={trunk} />
            <path d={`M-2000 ${mid}H${gateX}`} stroke="var(--color-bg)" strokeWidth="7" className="flowing" />
            {list.map((b, i) => {
              const s = starts[i]!, t = targets[i]!, x = turns[i]!, w = widths[i]!;
              const points: Point[] = [[out - 8, s], [x, s], [x, t], [endX, t]];
              // A pipe that barely moves over has no room for two elbows, so it
              // leans across instead. All lean at one rate, so none touch.
              const d = Math.abs(s - t) < Math.max(w * 1.2, 30)
                ? `M${out - 8} ${s}H${turnFrom}C${turnFrom + lean / 2} ${s} ${turnFrom + lean / 2} ${t} ${turnFrom + lean} ${t}H${endX}`
                : bend(points, Math.max(w * 0.85, 20));
              return (
                <g key={b.key} fill="none">
                  <path d={d} stroke={b.colour} strokeWidth={w} pathLength={1} className="laid" />
                  {w > 14 && <path d={d} stroke="var(--color-on-pipe)" strokeWidth="7" className="flowing" />}
                  <rect x={endX - 5} y={t - w / 2 - 6} width="10" height={w + 12} rx="3" fill={b.colour} />
                </g>
              );
            })}
          </svg>
          <div className="absolute bg-ink rounded-xl flex items-center justify-center"
            style={{ left: gateX, width: gateW, top: mid - trunk / 2 - 16, height: trunk + 32 }}>
            <Mark size={narrow ? 28 : 44} />
          </div>
          {list.map((b, i) => (
            <div key={b.key} className="absolute -translate-y-1/2 min-w-0" style={{ left: endX + (narrow ? 14 : 24), right: 0, top: targets[i]! }}>
              <p className="flex items-baseline gap-2.5">
                <span className="sign num text-[26px] sm:text-[34px]">{b.count.toLocaleString()}</span>
                <span className="font-bold truncate">{b.name}</span>
              </p>
              <p className="text-[14px] text-ink-soft leading-snug line-clamp-2">{formatPercent(b.count / total)}, {b.note}</p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

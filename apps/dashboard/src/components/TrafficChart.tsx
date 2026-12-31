import { useState } from 'react';
import type { Bucket } from '../lib/api';
import { formatCost, formatCount, formatMs } from '../lib/format';
import { useSize } from '../lib/useSize';

/**
 * Volume above, slowest 5% below, on one shared time axis, because the question
 * that follows "why was it slow?" is always "was it busy?". Both rows answer to
 * the same pointer.
 */
const VOLUME_H = 190;
const LATENCY_H = 90;
const LEFT = 52;

/** 1, 2 or 5 times a power of ten: the smallest that covers the maximum. */
function niceMax(max: number): number {
  if (max <= 0) return 1;
  const step = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 5, 10].map((m) => m * step).find((v) => v >= max)!;
}

export function TrafficChart({ data, hours }: { data: Bucket[]; hours: number }) {
  const [ref, { width }] = useSize<HTMLDivElement>();
  const [at, setAt] = useState<number | null>(null);

  const plot = Math.max(width - LEFT, 1);
  const slot = plot / data.length;
  const bar = Math.max(2, Math.min(slot * 0.72, 40));
  const maxN = niceMax(Math.max(...data.map((b) => b.requests)));
  const maxMs = niceMax(Math.max(...data.map((b) => b.p95LatencyMs)));
  const x = (i: number): number => LEFT + slot * i + (slot - bar) / 2;

  const when = (iso: string): string => new Date(iso).toLocaleString([], hours <= 24
    ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric', ...(hours <= 168 ? { hour: 'numeric' } : {}) });
  const every = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(plot / 110))));
  const picked = at === null ? null : data[at] ?? null;

  const totals = data.reduce((t, b) => ({ n: t.n + b.requests, c: t.c + b.cacheHits, e: t.e + b.errors }), { n: 0, c: 0, e: 0 });

  return (
    <div>
      <p className="num min-h-[3em] sm:min-h-[1.5em] text-ink-soft" aria-live="off">
        {picked === null ? 'Point at a bar to read it.' : (
          <><b className="text-ink">{when(picked.bucket)}</b>: {picked.requests} requests, {picked.cacheHits} from cache, {picked.errors} without an answer, {formatCost(picked.costUsd)} spent, slowest 5% took {formatMs(picked.p95LatencyMs)}</>
        )}
      </p>
      <div ref={ref} className="mt-4" onPointerLeave={() => setAt(null)}>
        {width > 0 && (
          <svg width={width} height={VOLUME_H + LATENCY_H + 74} role="img" className="text-[14px] num block"
            aria-label={`Requests over time: ${totals.n} in total, ${totals.c} from cache, ${totals.e} without an answer.`}>
            <Gridline y={8} label={formatCount(maxN)} width={width} />
            <Gridline y={8 + VOLUME_H} label="0" width={width} />
            <Gridline y={VOLUME_H + 44} label={formatMs(maxMs)} width={width} />
            <Gridline y={VOLUME_H + 44 + LATENCY_H} label="0ms" width={width} />
            {data.map((b, i) => {
              const parts = [
                { n: Math.max(b.requests - b.errors - b.cacheHits, 0), c: 'var(--color-primary)' },
                { n: b.cacheHits, c: 'var(--color-cache)' },
                { n: b.errors, c: 'var(--color-failed)' },
              ];
              let y = 8 + VOLUME_H;
              const latency = (b.p95LatencyMs / maxMs) * LATENCY_H;
              return (
                <g key={b.bucket} opacity={at === null || at === i ? 1 : 0.4}>
                  {parts.map((p, k) => {
                    if (p.n === 0) return null;
                    const h = Math.max((p.n / maxN) * VOLUME_H, 2);
                    y -= h;
                    return <rect key={k} x={x(i)} y={y} width={bar} height={Math.max(h - 2, 1.5)} rx={Math.min(3, h / 3)} fill={p.c} />;
                  })}
                  {b.requests > 0 && (
                    <rect x={x(i)} y={VOLUME_H + 44 + LATENCY_H - latency} width={bar} height={latency} rx="3" fill="var(--color-ink-soft)" />
                  )}
                  {i % every === 0 && (
                    <text x={x(i) + bar / 2} y={VOLUME_H + LATENCY_H + 68} textAnchor={i === 0 ? 'start' : 'middle'} dx={i === 0 ? -bar / 2 : 0} fill="var(--color-ink-soft)">{when(b.bucket)}</text>
                  )}
                  <rect x={LEFT + slot * i} y="0" width={slot} height={VOLUME_H + LATENCY_H + 48} fill="transparent"
                    onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} />
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <ul className="flex flex-wrap gap-x-7 gap-y-2 mt-3 text-ink-soft">
        <Key colour="var(--color-primary)">Answered by a provider</Key>
        <Key colour="var(--color-cache)">From cache</Key>
        <Key colour="var(--color-failed)">No answer</Key>
        <Key colour="var(--color-ink-soft)">How long the slowest 5% took</Key>
      </ul>
    </div>
  );
}

function Gridline({ y, label, width }: { y: number; label: string; width: number }) {
  return (
    <g>
      <line x1={LEFT} x2={width} y1={y} y2={y} stroke="var(--color-rule)" />
      <text x={LEFT - 10} y={y + 5} textAnchor="end" fill="var(--color-ink-soft)">{label}</text>
    </g>
  );
}

function Key({ colour, children }: { colour: string; children: string }) {
  return <li className="flex items-center gap-2"><span className="w-3.5 h-3.5 rounded-full -mt-0.5" style={{ background: colour }} aria-hidden="true" />{children}</li>;
}

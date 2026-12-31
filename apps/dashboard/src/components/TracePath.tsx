import type { RequestAttempt } from '../lib/api';
import { formatMs, STATUS_LABEL } from '../lib/format';
import { providerPipe } from '../lib/pipes';

/**
 * Where one request's time went, as a run of pipe: each provider it tried, to
 * scale, and then the slice Conduit itself added.
 */
export function TracePath({ attempts, overheadMs }: {
  attempts: Array<Pick<RequestAttempt, 'provider' | 'status' | 'duration_ms'>>; overheadMs: number;
}) {
  const total = attempts.reduce((ms, a) => ms + a.duration_ms, 0) + overheadMs;
  const share = (ms: number): number => ms / Math.max(total, 1);
  const rows = attempts.map((a, i) => ({
    ...a, share: share(a.duration_ms),
    start: share(attempts.slice(0, i).reduce((ms, b) => ms + b.duration_ms, 0)),
  }));

  return (
    <ol className="flex flex-col gap-3">
      {rows.map((a, i) => {
        const ok = a.status === 'SUCCESS';
        return (
          <li key={i}>
            <p className="flex justify-between gap-4 mb-1.5">
              <span className="min-w-0 truncate"><b>{a.provider}</b> <span className="text-ink-soft">{ok ? 'answered' : (STATUS_LABEL[a.status] ?? a.status).toLowerCase()}</span></span>
              <span className="num shrink-0">{formatMs(a.duration_ms)}</span>
            </p>
            <div className="h-5 rounded-full bg-surface-2 relative overflow-hidden">
              <span
                className="absolute inset-y-0 rounded-full min-w-5"
                style={{
                  left: `${Math.min(a.start * 100, 96)}%`, width: `${a.share * 100}%`,
                  background: ok ? providerPipe(a.provider) : 'var(--color-failed)',
                }}
              />
            </div>
          </li>
        );
      })}
      <li className="flex justify-between gap-4 text-ink-soft">
        <span>Added by Conduit</span><span className="num">{formatMs(overheadMs)}</span>
      </li>
    </ol>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Bucket, type ModelRow, type Overview as OverviewData, type TrafficRoutes } from '../lib/api';
import { formatCost, formatCount, formatMs, formatPercent } from '../lib/format';
import { buttonClass, Empty, ErrorState, Loading } from '../components/primitives';
import { canManageKeys, useMe } from '../lib/me';
import { FlowMap } from '../components/FlowMap';
import { RangePicker } from '../components/RangePicker';
import { RANGES } from '../lib/ranges';
import { TrafficChart } from '../components/TrafficChart';

interface Data { hours: number; o: OverviewData; t: Bucket[]; m: ModelRow[]; r: TrafficRoutes }

export function Overview() {
  const mayCreate = canManageKeys(useMe());
  const [hours, setHours] = useState(24);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false; // a slow answer for an old range must not replace a new one
    const load = (): void => {
      Promise.all([api.overview(hours), api.timeseries(hours), api.models(hours), api.routes(hours)])
        .then(([o, t, m, r]) => { if (!stale) { setData({ hours, o, t, m, r }); setError(null); } })
        .catch((e: Error) => { if (!stale) setError(e.message); });
    };
    load();
    const id = setInterval(load, 15_000);
    return () => { stale = true; clearInterval(id); };
  }, [hours, attempt]);

  const retry = useCallback(() => { setError(null); setAttempt((n) => n + 1); }, []);

  if (error !== null && data === null) return <ErrorState message={error} onRetry={retry} />;
  if (data === null) return <Loading rows={6} />;

  const { o } = data;
  const phrase = RANGES.find((r) => r.value === data.hours)?.phrase ?? '';

  return (
    <div className={data.hours === hours ? '' : 'opacity-60 transition-opacity'}>
      <div data-tour="spend">
        <div className="flex flex-col-reverse lg:flex-row lg:items-start justify-between gap-6">
          <h1 className="sign text-[clamp(2.25rem,4.9vw,4.25rem)] max-w-[17ch] num">
            {o.requests === 0 ? `No traffic ${phrase}.` : (
              <>{formatCost(o.costUsd)} for {o.requests.toLocaleString()} {o.requests === 1 ? 'request' : 'requests'} {phrase}.</>
            )}
          </h1>
          <RangePicker hours={hours} onChange={setHours} />
        </div>
        {error !== null && <p role="alert" className="mt-4 text-failed-ink font-semibold">Couldn’t refresh: {error}. These numbers may be out of date.</p>}

        {o.requests > 0 && (
          <p className="mt-6 text-[18px] text-ink-soft max-w-[62ch] num">
            Half were answered within <b className="text-ink">{formatMs(o.p50LatencyMs)}</b> and 95% within <b className="text-ink">{formatMs(o.p95LatencyMs)}</b>.
            They used {formatCount(o.totalTokens)} tokens.
            {o.unpricedRequests > 0 && <> The total leaves out {o.unpricedRequests.toLocaleString()} {o.unpricedRequests === 1 ? 'request' : 'requests'} whose cost isn’t known.</>}
          </p>
        )}
      </div>

      {o.requests === 0 ? (
        <Empty
          title="Nothing in the pipe yet"
          body={mayCreate ? 'Create a key and send a request. It will show up here within 15 seconds.' : 'Requests show up here within 15 seconds of being sent.'}
          {...(mayCreate ? { action: <Link to="/app/keys" className={buttonClass('primary')}>Create a key</Link> } : {})}
        />
      ) : (
        <>
          <section className="mt-14" aria-label="Where requests went" data-tour="flow"><FlowMap key={data.hours} routes={data.r} /></section>

          <section className="mt-20" data-tour="time">
            <h2 className="sign text-[32px] mb-3">Over time</h2>
            <TrafficChart data={data.t} hours={data.hours} />
          </section>

          <section className="mt-20">
            <h2 className="sign text-[32px] mb-6">By model</h2>
            <Models rows={data.m} />
          </section>
        </>
      )}
    </div>
  );
}

function Models({ rows }: { rows: ModelRow[] }) {
  const most = Math.max(...rows.map((r) => r.requests));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left num">
        <thead className="text-ink-soft">
          <tr>
            <th scope="col" className="font-normal pb-2">Model</th>
            <th scope="col" className="font-normal pb-2 w-[42%] hidden md:table-cell"><span className="sr-only">Share</span></th>
            <th scope="col" className="font-normal pb-2 text-right">Requests</th>
            <th scope="col" className="font-normal pb-2 text-right hidden sm:table-cell">No answer</th>
            <th scope="col" className="font-normal pb-2 text-right">Spend</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.provider}/${r.model}`} className="border-t border-rule">
              <th scope="row" className="py-3.5 pr-4 font-bold">{r.model}<span className="block font-normal text-[14px] text-ink-soft">{r.provider}</span></th>
              <td className="px-6 hidden md:table-cell">
                <div className="h-5 flex rounded-full overflow-hidden min-w-5" style={{ width: `${(r.requests / most) * 100}%` }}>
                  <span className="bg-primary" style={{ flexGrow: 1 - r.errorRate }} />
                  <span className="bg-failed" style={{ flexGrow: r.errorRate }} />
                </div>
              </td>
              <td className="text-right">{r.requests.toLocaleString()}</td>
              <td className="text-right hidden sm:table-cell">{r.errorRate === 0 ? <span className="text-ink-faint">none</span> : formatPercent(r.errorRate)}</td>
              <td className="text-right font-bold pl-4">{r.costKnown || Number(r.costUsd) > 0 ? formatCost(r.costUsd) : <span className="font-normal text-ink-soft">not known</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

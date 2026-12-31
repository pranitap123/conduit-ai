import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, type RequestDetail, type RequestRow } from '../lib/api';
import { formatCost, formatDateTime, formatMs, formatTime, STATUS_LABEL } from '../lib/format';
import { Button, Empty, ErrorState, inputClass, Loading, Outcome } from '../components/primitives';
import { isStandby, providerPipe } from '../lib/pipes';
import { TracePath } from '../components/TracePath';

export function Requests() {
  const [rows, setRows] = useState<RequestRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [model, setModel] = useState('');
  const [cacheOnly, setCacheOnly] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const params = useCallback((before?: string): Record<string, string> => ({
    limit: '50', ...(status ? { status } : {}), ...(model ? { model } : {}),
    ...(cacheOnly ? { cacheHit: 'true' } : {}), ...(before ? { before } : {}),
  }), [status, model, cacheOnly]);

  useEffect(() => {
    let stale = false;
    const id = setTimeout(() => {
      api.requests(params())
        .then((r) => { if (!stale) { setRows(r.data); setCursor(r.data.length < 50 ? null : r.nextCursor); setError(null); } })
        .catch((e: Error) => { if (!stale) setError(e.message); });
    }, 150); // typing a model name should not send a query per letter
    return () => { stale = true; clearTimeout(id); };
  }, [params, attempt]);

  const loadMore = (): void => {
    if (cursor === null) return;
    api.requests(params(cursor))
      .then((r) => { setRows((prev) => [...(prev ?? []), ...r.data]); setCursor(r.data.length < 50 ? null : r.nextCursor); })
      .catch((e: Error) => setError(e.message));
  };

  const close = useCallback(() => setSelected(null), []);
  const filtered = status !== '' || model !== '' || cacheOnly;

  return (
    <div>
      <h1 className="sign text-[clamp(2.25rem,4.9vw,4.25rem)]">Requests</h1>

      <form className="mt-8 mb-6 flex flex-wrap items-center gap-3" onSubmit={(e) => e.preventDefault()}>
        <select aria-label="Outcome" value={status} onChange={(e) => setStatus(e.target.value)} className={`${inputClass} sm:!w-52`}>
          <option value="">Any outcome</option>
          {Object.entries(STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <input aria-label="Model" value={model} onChange={(e) => setModel(e.target.value)} placeholder="Exact model name" className={`${inputClass} sm:!w-60`} />
        <label className="flex items-center gap-2.5 h-11 px-2 cursor-pointer">
          <input type="checkbox" checked={cacheOnly} onChange={(e) => setCacheOnly(e.target.checked)} className="w-5 h-5 accent-cache -mt-0.5" />
          From cache only
        </label>
        {filtered && <Button onClick={() => { setStatus(''); setModel(''); setCacheOnly(false); }}>Clear filters</Button>}
      </form>

      {error !== null ? <ErrorState message={error} onRetry={() => { setError(null); setAttempt((n) => n + 1); }} />
        : rows === null ? <Loading rows={8} />
        : rows.length === 0 ? (
          <Empty title={filtered ? 'Nothing matches' : 'No requests yet'}
            body={filtered ? 'Try a different outcome, or clear the filters.' : 'Requests appear here as soon as your app sends one.'} />
        ) : (
          <>
            <Table rows={rows} selectedId={selected} onSelect={setSelected} />
            {cursor !== null && <div className="mt-6"><Button onClick={loadMore}>Show older requests</Button></div>}
          </>
        )}
      {selected !== null && <Trace key={selected} id={selected} onClose={close} />}
    </div>
  );
}

function pipeFor(r: RequestRow): string {
  if (r.cache_hit) return 'var(--color-cache)';
  if (r.status !== 'SUCCESS') return 'var(--color-failed)';
  return providerPipe(r.provider);
}

function Table({ rows, selectedId, onSelect }: { rows: RequestRow[]; selectedId: string | null; onSelect: (id: string) => void }) {
  // Scaled to the slowest request shown, so the outlier is visible at a glance.
  const slowest = Math.max(...rows.map((r) => r.latency_ms), 1);
  return (
    <table className="w-full text-left num table-fixed" data-tour="requests">
      <thead className="text-ink-soft">
        <tr>
          <th scope="col" className="font-normal pb-2 w-28 hidden sm:table-cell">Time</th>
          <th scope="col" className="font-normal pb-2 sm:w-[24%]">Request</th>
          <th scope="col" className="font-normal pb-2 hidden lg:table-cell">Outcome</th>
          <th scope="col" className="font-normal pb-2 w-[34%] hidden md:table-cell">How long it took</th>
          <th scope="col" className="font-normal pb-2 w-28 text-right">Cost</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} data-request-row={r.id} 
            onClick={(e) => { e.currentTarget.querySelector('button')?.focus(); onSelect(r.id); }} // focus returns here on close
            className={`border-t border-rule cursor-pointer ${r.id === selectedId ? 'bg-surface-2' : 'hover:bg-surface'}`}>
            <td className="py-3 text-ink-soft hidden sm:table-cell">{formatTime(r.created_at)}</td>
            <td className="py-3 pr-3">
              <button type="button" className="font-bold text-left truncate max-w-full block" onClick={(e) => { e.stopPropagation(); onSelect(r.id); }}>{r.model}</button>
              <span className="lg:hidden text-[14px]"><Outcome status={r.status} /></span>
            </td>
            <td className="py-3 hidden lg:table-cell truncate [&>*]:align-middle">
              <Outcome status={r.status} />
              {r.status === 'SUCCESS' && (r.cache_hit || r.retry_count > 0 || isStandby(r.provider)) && <span className="text-ink-soft">{r.cache_hit ? ' from cache' : ` by ${r.provider}`}</span>}
            </td>
            <td className="py-3 pr-6 hidden md:table-cell">
              <span className="flex items-center gap-3">
                <span className="h-3.5 rounded-full min-w-3.5 shrink-0" style={{ width: `${(r.latency_ms / slowest) * 72}%`, background: pipeFor(r) }} />
                {formatMs(r.latency_ms)}
              </span>
            </td>
            <td className="py-3 text-right font-semibold">{r.cost_known ? formatCost(r.cost_usd) : <span className="font-normal text-ink-soft">not known</span>}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Trace({ id, onClose }: { id: string; onClose: () => void }) {
  const [data, setData] = useState<RequestDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => { api.request(id).then(setData).catch((e: Error) => setError(e.message)); }, [id]);
  useEffect(() => {
    // A native modal: the browser traps focus, handles Escape and restores focus.
    const el = dialog.current;
    if (el !== null && !el.open) el.showModal();
    return () => el?.close();
  }, []);

  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => { if (e.target === dialog.current) dialog.current?.close(); }}
      aria-label="Request detail"
      className="drawer m-0 ml-auto h-dvh max-h-none w-full max-w-[34rem] bg-surface text-ink p-0 backdrop:bg-black/55">
      <div className="min-h-full px-6 sm:px-9 py-6">
        <div className="flex justify-end"><Button onClick={() => dialog.current?.close()}>Close</Button></div>
        {error !== null ? <ErrorState message={error} /> : data === null ? <Loading rows={6} /> : <TraceBody d={data} />}
      </div>
    </dialog>
  );
}

function TraceBody({ d }: { d: RequestDetail }) {
  const attempts = d.attempts.length > 0 ? d.attempts
    : d.upstream_ms !== null && !d.cache_hit ? [{ provider: d.provider, status: d.status, duration_ms: d.upstream_ms }] : [];
  return (
    <div className="num">
      <h2 className="sign text-[34px] break-words">{d.model}</h2>
      <p className="mt-3"><Outcome status={d.status} code={d.status_code} /></p>
      <p className="mt-1 text-ink-soft">{formatDateTime(d.created_at)}, {formatMs(d.latency_ms)} in all</p>

      <div className="mt-9">
        {attempts.length > 0 ? <TracePath attempts={attempts} overheadMs={Math.max(d.latency_ms - (d.upstream_ms ?? 0), 0)} />
          : <p className="text-ink-soft">{d.cache_hit ? 'Answered from cache. No provider was called.' : 'Stopped at the gateway. No provider was called.'}</p>}
      </div>

      {d.error_message !== null && (
        <p className="code text-[14px] mt-7 p-4 rounded-md bg-surface-2 break-words">{d.error_message}</p>
      )}

      <p className="mt-9 flex items-baseline justify-between border-t border-rule pt-5">
        <span>Cost</span>
        <span className="sign text-[34px]">{d.cost_known ? formatCost(d.cost_usd) : 'Not known'}</span>
      </p>

      <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-8 gap-y-2.5">
        <Row label="Tokens in">{d.prompt_tokens ?? 'not reported'}</Row>
        <Row label="Tokens out">{d.completion_tokens ?? 'not reported'}</Row>
        <Row label="Streamed">{d.streamed ? 'Yes' : 'No'}</Row>
        {d.redacted_count > 0 && <Row label="Personal details removed">{d.redacted_count}</Row>}
        <Row label="Project">{d.project_name ?? 'Deleted'}</Row>
        <Row label="Key">{d.api_key_name ?? 'Deleted'}</Row>
        <Row label="Request ID"><span className="code text-[14px]">{d.id}</span></Row>
        {d.trace_id !== null && <Row label="Trace ID"><span className="code text-[14px]">{d.trace_id}</span></Row>}
      </dl>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <><dt className="text-ink-soft whitespace-nowrap">{label}</dt><dd className="text-right break-all">{children}</dd></>;
}

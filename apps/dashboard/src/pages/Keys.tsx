import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type ApiKeyRow } from '../lib/api';
import { formatCost, formatDay, formatWhen } from '../lib/format';
import { canManageKeys, useMe } from '../lib/me';
import { Button, Empty, ErrorState, Field, inputClass, Loading } from '../components/primitives';

export function Keys() {
  const me = useMe();
  const mayManage = canManageKeys(me);
  const [keys, setKeys] = useState<ApiKeyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [days, setDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const load = useCallback(() => {
    api.keys().then((k) => { setKeys(k); setError(null); }).catch((e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const create = async (): Promise<void> => {
    if (name.trim() === '') return;
    setBusy(true); setCreateError(null);
    try {
      const res = await api.createKey(name.trim(), days === '' ? undefined : Number(days));
      setSecret(res.plaintext);
      setName(''); setDays(''); setCreating(false);
      load();
    } catch (e) {
      setCreateError((e as Error).message);
    } finally { setBusy(false); }
  };

  const active = keys?.filter((k) => !isEnded(k)) ?? [];
  const ended = keys?.filter(isEnded) ?? [];
  const sent = keys?.reduce((n, k) => n + k.usage.requests, 0) ?? 0;
  const most = Math.max(1, ...(keys ?? []).map((k) => k.usage.requests));
  const row = (k: ApiKeyRow) => <KeyRow key={k.id} k={k} most={most} mayRevoke={mayManage} onRevoked={load} />;

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-5">
        <h1 className="sign text-[clamp(2.25rem,4.9vw,4.25rem)]">Keys</h1>
        {mayManage && !creating && secret === null && keys !== null && keys.length > 0 && <Button variant="primary" onClick={() => setCreating(true)}>Create a key</Button>}
      </div>

      {active.length > 0 && (
        <p className="mt-6 text-[18px] text-ink-soft num">
          {active.length === 1 ? 'One working key.' : `${active.length} working keys.`}{' '}
          {sent === 0 ? 'Nothing sent in the last 30 days.' : <>Together your keys sent <b className="text-ink">{sent.toLocaleString()} {sent === 1 ? 'request' : 'requests'}</b> in the last 30 days.</>}
        </p>
      )}

      {creating && (
        <form className="mt-8 p-6 sm:p-8 rounded-xl bg-surface max-w-xl" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label="What will use this key?" value={name} onChange={setName} placeholder="Checkout service" required autoFocus />
          <label className="block mt-5">
            <span className="block mb-1.5 font-semibold">Stops working</span>
            <select value={days} onChange={(e) => setDays(e.target.value)} className={inputClass}>
              <option value="">Never, until you revoke it</option>
              <option value="7">After 7 days</option>
              <option value="30">After 30 days</option>
              <option value="90">After 90 days</option>
              <option value="365">After a year</option>
            </select>
          </label>
          {createError !== null && <p role="alert" className="mt-3 text-failed-ink font-semibold">{createError}</p>}
          <div className="mt-5 flex gap-3">
            <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Creating…' : 'Create a key'}</Button>
            <Button onClick={() => { setCreating(false); setName(''); setCreateError(null); }}>Cancel</Button>
          </div>
        </form>
      )}

      {secret !== null && <NewKey secret={secret} onDone={() => setSecret(null)} />}

      <div className="mt-10">
        {error !== null ? <ErrorState message={error} onRetry={load} />
          : keys === null ? <Loading rows={4} />
          : keys.length === 0 && !creating ? (
            <Empty title="No keys yet" body="Your app sends a key with each request, so Conduit knows whose traffic it is."
              {...(mayManage ? { action: <Button variant="primary" onClick={() => setCreating(true)}>Create a key</Button> } : {})} />
          ) : (
            <>
              <ul data-tour="keys">{active.map(row)}</ul>
              {ended.length > 0 && (
                <section className="mt-14">
                  <h2 className="sign text-[24px] mb-4">No longer working</h2>
                  <ul className="text-ink-soft">{ended.map(row)}</ul>
                </section>
              )}
            </>
          )}
      </div>
      {me !== null && !me.demo && <SignOutEverywhere />}
    </div>
  );
}

const isEnded = (k: ApiKeyRow): boolean =>
  k.revoked_at !== null || (k.expires_at !== null && Date.parse(k.expires_at) <= Date.now());

function keyHistory(k: ApiKeyRow): string {
  if (k.revoked_at !== null) return `Revoked ${formatDay(k.revoked_at)}`;
  if (k.expires_at !== null) return `${isEnded(k) ? 'Expired' : 'Expires'} ${formatDay(k.expires_at)}`;
  return `Created ${formatDay(k.created_at)}`;
}

function SignOutEverywhere() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const run = (): void => {
    api.logoutEverywhere().then(() => navigate('/login')).catch((e: Error) => setError(e.message));
  };
  return (
    <section className="mt-20 flex flex-wrap items-center justify-between gap-5">
      <div>
        <h2 className="sign text-[24px]">Left yourself signed in somewhere?</h2>
        <p className="mt-2 text-ink-soft">This signs you out on every device, including this one. Your keys keep working.</p>
        {error !== null && <p role="alert" className="mt-2 text-failed-ink font-semibold">{error}</p>}
      </div>
      <Button onClick={run}>Sign out everywhere</Button>
    </section>
  );
}

function KeyRow({ k, most, mayRevoke, onRevoked }: { k: ApiKeyRow; most: number; mayRevoke: boolean; onRevoked: () => void }) {
  const { requests, costUsd, unpriced } = k.usage;
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revoke = async (): Promise<void> => {
    try { await api.revokeKey(k.id); onRevoked(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <li className={`border-t border-rule py-6 grid gap-x-12 gap-y-5 items-center ${mayRevoke ? 'md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)_5.5rem]' : 'md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.3fr)]'}`}>
      <div className="min-w-0">
        <p className="sign text-[24px] leading-tight! truncate">{k.name}</p>
        <p className="mt-1 text-[15px] text-ink-soft">{k.project_name} <span className="code text-[14px] ml-2">tg_live_{k.prefix.slice(0, 4)}…{k.last4}</span></p>
        <p className="mt-1 text-[15px] text-ink-soft num">
          {k.last_used_at === null ? 'Never used' : `Last used ${formatWhen(k.last_used_at)}`}. {keyHistory(k)}.
        </p>
      </div>
      <div className="num">
        <div className="flex items-baseline justify-between gap-4">
          <span className="text-ink-soft"><b className="text-[20px] text-ink">{requests.toLocaleString()}</b> {requests === 1 ? 'request' : 'requests'}</span>
          <span className="text-ink-soft"><b className="text-[20px] text-ink">{unpriced > 0 && unpriced === requests ? 'Not known' : formatCost(costUsd)}</b> spent</span>
        </div>
        <div className="mt-2 h-5 rounded-full bg-surface overflow-hidden" aria-hidden="true">
          {requests > 0 && <div className="h-full min-w-5 rounded-full bg-primary" style={{ width: `${(requests / most) * 100}%` }} />}
        </div>
        {unpriced > 0 && unpriced < requests && <p className="mt-1.5 text-[14px] text-ink-soft">Leaves out {unpriced.toLocaleString()} whose cost isn’t known.</p>}
      </div>
      {!isEnded(k) && mayRevoke && (asking ? (
        <div className="flex flex-wrap items-center gap-3 md:col-span-3" role="group" aria-label={`Revoke ${k.name}`}>
          <span className="font-semibold">Apps using it stop working now.</span>
          <Button variant="danger" onClick={() => void revoke()}>Revoke key</Button>
          <Button onClick={() => setAsking(false)}>Keep it</Button>
        </div>
      ) : <div><Button onClick={() => setAsking(true)}>Revoke</Button></div>)}
      {error !== null && <p role="alert" className="md:col-span-3 text-failed-ink font-semibold">{error}</p>}
    </li>
  );
}

function NewKey({ secret, onDone }: { secret: string; onDone: () => void }) {
  const command = `curl ${window.location.origin}/v1/chat/completions \\
  -H "Authorization: Bearer ${secret}" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "mock-small", "messages": [{"role": "user", "content": "hi"}]}'`;
  return (
    <section className="on-pale mt-8 p-6 sm:p-9 rounded-xl" style={{ background: 'var(--color-cache)', ['--color-ink-soft' as string]: '#0b2f26' }}>
      <h2 className="sign text-[32px]">Copy this key now</h2>
      <p className="mt-2 max-w-[56ch]">We only store a fingerprint of it, so this is the one time it can be shown.</p>
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <code className="code text-[15px] font-semibold break-all flex-1 basis-72">{secret}</code>
        <Copy text={secret} label="Copy key" />
      </div>
      <p className="mt-8 mb-2 font-bold">Try it</p>
      <pre className="code text-[13px] leading-relaxed whitespace-pre-wrap break-all bg-on-pipe text-[#f3f6ee] rounded-md p-4">{command}</pre>
      <div className="mt-4 flex flex-wrap gap-3">
        <Copy text={command} label="Copy command" />
        <Button onClick={onDone}>I’ve saved the key</Button>
      </div>
    </section>
  );
}

function Copy({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const id = setTimeout(() => setState('idle'), 2_000);
    return () => clearTimeout(id);
  }, [state]);
  const copy = (): void => {
    // Undefined on plain-HTTP origins, where the text is still selectable.
    const clip = navigator.clipboard as Clipboard | undefined;
    if (clip === undefined) { setState('failed'); return; }
    clip.writeText(text).then(() => setState('copied'), () => setState('failed'));
  };
  return <Button onClick={copy}>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy it' : label}</Button>;
}

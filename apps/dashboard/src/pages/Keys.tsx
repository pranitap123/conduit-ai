import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type ApiKeyRow } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { Button, Empty, ErrorState, Field, inputClass, Loading } from '../components/primitives';

export function Keys() {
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

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-5">
        <h1 className="sign text-[clamp(2.25rem,4.9vw,4.25rem)]">Keys</h1>
        {!creating && secret === null && keys !== null && keys.length > 0 && <Button variant="primary" onClick={() => setCreating(true)}>Create a key</Button>}
      </div>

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
              action={<Button variant="primary" onClick={() => setCreating(true)}>Create a key</Button>} />
          ) : (
            <>
              <ul>{active.map((k) => <KeyRow key={k.id} k={k} onRevoked={load} />)}</ul>
              {ended.length > 0 && (
                <section className="mt-14">
                  <h2 className="sign text-[24px] mb-4">No longer working</h2>
                  <ul className="text-ink-soft">{ended.map((k) => <KeyRow key={k.id} k={k} onRevoked={load} />)}</ul>
                </section>
              )}
            </>
          )}
      </div>
      <SignOutEverywhere />
    </div>
  );
}

const isEnded = (k: ApiKeyRow): boolean =>
  k.revoked_at !== null || (k.expires_at !== null && Date.parse(k.expires_at) <= Date.now());

function keyHistory(k: ApiKeyRow): string {
  if (k.revoked_at !== null) return `Revoked ${formatDateTime(k.revoked_at)}`;
  if (k.expires_at !== null) return `${isEnded(k) ? 'Expired' : 'Expires'} ${formatDateTime(k.expires_at)}`;
  return `Created ${formatDateTime(k.created_at)}`;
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

function KeyRow({ k, onRevoked }: { k: ApiKeyRow; onRevoked: () => void }) {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revoke = async (): Promise<void> => {
    try { await api.revokeKey(k.id); onRevoked(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <li className="border-t border-rule py-4 flex flex-wrap items-center gap-x-8 gap-y-3 min-h-[76px]">
      <div className="flex-1 basis-64 min-w-0">
        <p className="font-bold text-[18px] truncate">{k.name}</p>
        <p className="code text-[14px] text-ink-soft">tg_live_{k.prefix}…{k.last4}</p>
      </div>
      <p className="text-ink-soft num basis-56 sm:text-right">
        {keyHistory(k)}
        <span className="block text-[14px]">{k.last_used_at === null ? 'Never used' : `Last used ${formatDateTime(k.last_used_at)}`}</span>
      </p>
      {!isEnded(k) && (asking ? (
        <div className="flex flex-wrap items-center gap-3" role="group" aria-label={`Revoke ${k.name}`}>
          <span className="font-semibold">Apps using it stop working now.</span>
          <Button variant="danger" onClick={() => void revoke()}>Revoke key</Button>
          <Button onClick={() => setAsking(false)}>Keep it</Button>
        </div>
      ) : <Button onClick={() => setAsking(true)}>Revoke</Button>)}
      {error !== null && <p role="alert" className="w-full text-failed-ink font-semibold">{error}</p>}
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

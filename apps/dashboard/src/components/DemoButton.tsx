import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError, wake } from '../lib/api';
import { Button } from './primitives';
import { TOUR_START } from '../lib/links';
import { useWaiting, WAKING } from '../lib/useWaiting';

/** Straight into the demo account, no sign-up, either loose in it or on the guided tour. */
export function DemoButton({ variant = 'primary', tour = false }: { variant?: 'primary' | 'quiet'; tour?: boolean }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const waiting = useWaiting(busy);

  const enter = async (): Promise<void> => {
    setBusy(true); setError(null);
    try {
      await wake();
      await api.demo();
      navigate(tour ? TOUR_START : '/app');
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? e.message : 'The demo isn’t available right now.');
      setBusy(false);
    }
  };

  return (
    <div>
      <Button variant={variant} disabled={busy} onClick={() => void enter()}>{busy ? 'Opening…' : tour ? 'Take a tour' : 'Try the demo'}</Button>
      {waiting && <p role="status" className="mt-2 text-ink-soft">{WAKING}</p>}
      {error !== null && <p role="alert" className="mt-2 font-semibold text-failed-ink">{error}</p>}
    </div>
  );
}

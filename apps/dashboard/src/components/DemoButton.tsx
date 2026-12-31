import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiError } from '../lib/api';
import { Button } from './primitives';

/** Straight into the demo account, no sign-up. */
export function DemoButton({ variant = 'primary' }: { variant?: 'primary' | 'quiet' }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enter = async (): Promise<void> => {
    setBusy(true); setError(null);
    try {
      await api.demo();
      navigate('/app');
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? e.message : 'The demo isn’t available right now.');
      setBusy(false);
    }
  };

  return (
    <div>
      <Button variant={variant} disabled={busy} onClick={() => void enter()}>{busy ? 'Opening…' : 'Try the demo'}</Button>
      {error !== null && <p role="alert" className="mt-2 font-semibold text-failed-ink">{error}</p>}
    </div>
  );
}

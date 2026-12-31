import { useEffect, useState } from 'react';

/** True once `busy` has lasted long enough that the wait needs explaining. */
export function useWaiting(busy: boolean): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setLong(true), 3_000);
    return () => { clearTimeout(id); setLong(false); };
  }, [busy]);
  return long;
}

export const WAKING = 'Waking the server. This can take a minute.';

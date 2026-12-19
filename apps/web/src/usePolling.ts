import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';

/**
 * Reads a resource again every few seconds. When a read fails the last data stays,
 * marked as stale by `lost`, so that an old picture is never taken for a live one.
 */
export function usePolling<T>(path: string, onExpired: () => void, everyMs = 5000) {
  const [state, setState] = useState<{ data: T | null; at: Date | null; lost: boolean }>({ data: null, at: null, lost: false });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await api<T>('GET', path);
        if (!stopped) setState({ data, at: new Date(), lost: false });
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status === 401) return onExpired();
        setState((previous) => ({ ...previous, lost: true }));
      }
      // The next read is planned after this one, so that reads never pile up.
      if (!stopped) timer = setTimeout(read, everyMs);
    }
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [path, onExpired, everyMs, round]);

  return { ...state, refresh: useCallback(() => setRound((value) => value + 1), []) };
}

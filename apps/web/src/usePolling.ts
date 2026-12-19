import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from './api.ts';

/**
 * Reads a resource again every few seconds. When a read fails the last data stays,
 * marked as stale by `lost`, so that an old picture is never taken for a live one.
 */
export function usePolling<T>(path: string, onExpired: () => void, everyMs = 5000) {
  type State = { path: string; data: T | null; at: Date | null; lost: boolean };
  const empty: State = { path, data: null, at: null, lost: false };
  const [state, setState] = useState<State>(empty);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const data = await api<T>('GET', path);
        if (!stopped) setState({ path, data, at: new Date(), lost: false });
      } catch (error) {
        if (stopped) return;
        if (error instanceof ApiError && error.status === 401) return onExpired();
        setState((previous) => ({ ...(previous.path === path ? previous : { path, data: null, at: null }), lost: true }));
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

  // What was read at another address is never shown under this one.
  return { ...(state.path === path ? state : empty), refresh: useCallback(() => setRound((value) => value + 1), []) };
}

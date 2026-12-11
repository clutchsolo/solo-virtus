import { useCallback, useEffect, useState } from 'react';
import type { Access } from '../../auth/access';
import { authAvailable } from '../../auth/client';
import { onLockChange } from '../../auth/locks';
import { AUTH_STORAGE_KEY, readStoredSession, type StoredSession } from '../../auth/session';
import type { ProfileEntry } from '../../data/profiles';
import { defaultProfileAccess, onClosedByOtherTab } from '../settings/dataAccess';

// Shared account state for the account screens: re-read on every lock change (this or another tab), on focus,
// on visibility change and when the stored session changes in another tab (A35). Nothing here can unlock.

export type AccountState = {
  loading: boolean;
  configured: boolean;
  online: boolean;
  session: StoredSession | null;
  entry: ProfileEntry | null;
  access: Access | null;
  error: string | null;
};

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export function useAccount(): AccountState & { refresh: () => Promise<void> } {
  const online = useOnline();
  const [state, setState] = useState<Omit<AccountState, 'online'>>({
    loading: true,
    configured: authAvailable(),
    session: null,
    entry: null,
    access: null,
    error: null,
  });
  const refresh = useCallback(async () => {
    try {
      const { entry, access } = await defaultProfileAccess();
      setState({ loading: false, configured: authAvailable(), session: readStoredSession(), entry, access, error: null });
    } catch (e) {
      setState((s) => ({ ...s, loading: false, session: readStoredSession(), error: (e as Error).message }));
    }
  }, []);
  useEffect(() => {
    let live = true;
    const run = () => void (live && refresh());
    run();
    const stopLocks = onLockChange(run);
    const stopClosed = onClosedByOtherTab(run);
    const onStorage = (e: StorageEvent) => e.key === AUTH_STORAGE_KEY && run();
    window.addEventListener('storage', onStorage);
    return () => {
      live = false;
      stopLocks();
      stopClosed();
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh]);
  return { ...state, online, refresh };
}

import type { RunResult } from './runner';

// When and where sync runs (M3C_PLAN §9–§10; O-C1, O-C4).
// - Only the tab holding the Web Lock `sv2-sync-<profileId>` syncs; others skip (they never queue behind it).
// - Without Web Locks, sync is disabled with a reason; local use is unaffected (O-C4).
// - Automatic: on start, 5 s after the last local change, on reconnection, and every 5 minutes while visible
//   (O-C1); "Sync now" any time. No background sync (M7).
// - A lock announced by any tab (M3b `onLockChange`) aborts the running cycle at its next check.
// - Temporary failures back off from 5 s to 5 min with jitter; success resets it.

export const DEBOUNCE_MS = 5_000;
export const INTERVAL_MS = 5 * 60_000;
export const BACKOFF_MIN_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;

type LockLike = { request: (name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<unknown>) => Promise<unknown> };
export type CoordinatorDeps = {
  profileId: string;
  locks: LockLike | null | undefined;
  run: (signal: AbortSignal) => Promise<RunResult>;
  visible?: () => boolean;
  online?: () => boolean;
  onLockChange?: (fn: () => void) => () => void;
  random?: () => number;
  onStatus?: (s: CoordinatorStatus) => void;
};
export type CoordinatorStatus =
  | { state: 'disabled'; reason: 'web_locks_unavailable' }
  | { state: 'idle' | 'running' | 'held_elsewhere' | 'offline' }
  | { state: 'backoff'; retryInMs: number; last: RunResult }
  | { state: 'done'; last: RunResult };

export class SyncCoordinator {
  status: CoordinatorStatus = { state: 'idle' };
  private failures = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  constructor(private readonly d: CoordinatorDeps) {}

  private set(s: CoordinatorStatus) {
    this.status = s;
    this.d.onStatus?.(s);
  }

  start(): void {
    if (!this.d.locks) {
      this.set({ state: 'disabled', reason: 'web_locks_unavailable' });
      return;
    }
    this.interval = setInterval(() => {
      if (this.d.visible?.() ?? true) void this.trigger();
    }, INTERVAL_MS);
    void this.trigger();
  }
  stop(): void {
    this.stopped = true;
    for (const t of [this.debounce, this.retry]) if (t) clearTimeout(t);
    if (this.interval) clearInterval(this.interval);
  }
  /** A local write happened: sync 5 s after the last one. */
  localChanged(): void {
    if (!this.d.locks || this.stopped) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.trigger(), DEBOUNCE_MS);
  }
  reconnected = (): Promise<void> => this.trigger();
  syncNow = (): Promise<void> => this.trigger();

  trigger(): Promise<void> {
    if (!this.d.locks || this.stopped) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.cycle().finally(() => {
      this.running = null;
      if (this.again && !this.stopped) {
        this.again = false;
        void this.trigger();
      }
    });
    return this.running;
  }

  private async cycle(): Promise<void> {
    if (this.d.online && !this.d.online()) {
      this.set({ state: 'offline' });
      return;
    }
    const box: { result: RunResult | null } = { result: null };
    await this.d.locks!.request(`sv2-sync-${this.d.profileId}`, { ifAvailable: true }, async (lock) => {
      if (!lock) {
        this.set({ state: 'held_elsewhere' });
        return;
      }
      const ac = new AbortController();
      const unsub = this.d.onLockChange?.(() => ac.abort());
      this.set({ state: 'running' });
      try {
        box.result = await this.d.run(ac.signal);
      } finally {
        unsub?.();
      }
    });
    const r = box.result;
    if (!r) return;
    if (r.status === 'error' && (r.kind === 'temporary' || r.kind === 'jwt' || r.kind === 'invalid_token' || r.kind === 'record_too_large')) {
      this.failures++;
      const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (this.failures - 1));
      const wait = Math.round(base * (0.5 + 0.5 * (this.d.random?.() ?? Math.random())));
      this.set({ state: 'backoff', retryInMs: wait, last: r });
      if (this.retry) clearTimeout(this.retry);
      this.retry = setTimeout(() => void this.trigger(), wait);
      return;
    }
    if (r.status === 'ok') this.failures = 0;
    this.set({ state: 'done', last: r });
  }
}

import type { EntityTableName, SyncOp } from '../data/db';

// The only way the sync engine talks to the server: the M3a RPCs (protocol 1), through a client pinned to the sync
// context's exact session (M3C_PLAN §8.1). Server texts are never shown or logged; only their `sv:` codes are kept.

export const PROTOCOL = 1;
export const MAX_OPS = 500;
export const MAX_REQUEST_BYTES = 2 * 1024 * 1024;
export const MAX_RECORD_BYTES = 1536 * 1024;
export const PULL_LIMIT = 1000;

export type WireOp = { op_id: string; table: EntityTableName; row_id: string; op: SyncOp; base_revision: number | null; payload: Record<string, unknown>; payload_hash: string; local_revision: number };
export type ApplyResult = {
  op_id: string;
  status: 'applied' | 'conflict' | 'rejected';
  reason?: string;
  revision?: number;
  replayed?: boolean;
  noop?: boolean;
  server_row?: { revision: number; deleted: boolean; data: Record<string, unknown> } | null;
};
export type PulledRow = { table: EntityTableName; id: string; txid: string; revision: number; deleted: boolean; data: Record<string, unknown> };
export type PullPage = { rows: PulledRow[]; watermark: string; page_bytes: number; next_page_token: string | null; ack_token?: string };

export interface SyncServer {
  applyChanges(ops: WireOp[], initId?: string | null): Promise<{ results: ApplyResult[] }>;
  pull(since: string | null, pageToken: string | null, limit?: number): Promise<PullPage>;
  ack(ackToken: string): Promise<{ acked_cursor: string }>;
}

/** Why a call failed. Only `not_authorized` is definitive (locks, A36); `update_required` stops sync and keeps
 *  everything (A33); the token/cursor codes restart the pull (§5.1); everything else is temporary. */
export type SyncErrorKind = 'not_authorized' | 'update_required' | 'stale_initialization' | 'not_initialized' | 'invalid_token' | 'record_too_large' | 'jwt' | 'temporary';

export class SyncRpcError extends Error {
  override name = 'SyncRpcError';
  constructor(
    readonly kind: SyncErrorKind,
    readonly code: string,
  ) {
    super(`sync request failed (${code || kind})`);
  }
}

export function classifySyncError(e: unknown): SyncRpcError {
  if (e instanceof SyncRpcError) return e;
  const err = (e ?? {}) as { message?: unknown; code?: unknown };
  const message = typeof err.message === 'string' ? err.message : '';
  const code = (/^(sv:[a-z_]+)/.exec(message)?.[1] ?? (typeof err.code === 'string' ? err.code : '')).slice(0, 40);
  if (code === 'sv:not_authorized' && err.code === '42501') return new SyncRpcError('not_authorized', code);
  if (code === 'sv:not_authorized') return new SyncRpcError('not_authorized', code);
  if (code === 'sv:update_required') return new SyncRpcError('update_required', code);
  if (code === 'sv:stale_initialization') return new SyncRpcError('stale_initialization', code);
  if (code === 'sv:not_initialized' || code === 'sv:not_initializing') return new SyncRpcError('not_initialized', code);
  if (code === 'sv:invalid_token' || code === 'sv:invalid_cursor') return new SyncRpcError('invalid_token', code);
  if (code === 'sv:record_too_large') return new SyncRpcError('record_too_large', code);
  if (err.code === 'PGRST301' || err.code === 'PGRST303' || /jwt/i.test(message)) return new SyncRpcError('jwt', 'jwt');
  return new SyncRpcError('temporary', code);
}

type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>;

/** The real server, over any `rpc` function (supabase-js pinned client in the app; a fetch wrapper in CI tests). */
export function rpcServer(rpc: Rpc, deviceId: string): SyncServer {
  const call = async <T>(fn: string, args: Record<string, unknown>): Promise<T> => {
    let res: { data: unknown; error: unknown };
    try {
      res = await rpc(fn, { p_protocol: PROTOCOL, ...args });
    } catch (e) {
      throw classifySyncError(e);
    }
    if (res.error) throw classifySyncError(res.error);
    return res.data as T;
  };
  return {
    applyChanges: (ops, initId = null) => call('sv_apply_changes', { p_device_id: deviceId, p_ops: ops, p_init_id: initId }),
    pull: (since, pageToken, limit = PULL_LIMIT) => call('sv_pull_changes', { p_device_id: deviceId, p_since: since, p_page_token: pageToken, p_limit: limit }),
    ack: (ackToken) => call('sv_ack_pull', { p_device_id: deviceId, p_ack_token: ackToken }),
  };
}

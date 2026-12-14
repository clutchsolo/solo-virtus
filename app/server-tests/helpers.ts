import pg from 'pg';
import { canonicalJson, sha256Hex } from '../src/domain/canonical';
import type { EntityTableName } from '../src/data/db';
import { newId } from '../src/data/ids';

// Helpers for the M3a database tests. They talk to the DISPOSABLE Supabase stack started by the CI "database" job
// (O3-1). Credentials come from that job's environment (local, throwaway keys) and are never printed.

const env = (k: string, ...alts: string[]) => {
  for (const name of [k, ...alts]) if (process.env[name]) return process.env[name]!;
  throw new Error(`missing ${k}: run inside the CI database job`);
};
export const DB_URL = () => env('DB_URL');
const API_URL = () => env('API_URL');
const ANON = () => env('ANON_KEY', 'PUBLISHABLE_KEY');
const SERVICE = () => env('SERVICE_ROLE_KEY', 'SECRET_KEY');

export const PROTOCOL = 1;

let pool: pg.Pool | null = null;
/** Superuser-ish connection (the migration owner) for setup and inspection only. */
export const admin = () => (pool ??= new pg.Pool({ connectionString: DB_URL(), max: 12 }));
export async function closeAll() {
  await pool?.end();
  pool = null;
}

export type Account = { id: string; email: string; token: string };

/** A synthetic account (created through the local admin API), optionally allowed to use sync. */
export async function makeAccount(label: string, { allowed = true } = {}): Promise<Account> {
  const email = `${label}-${newId()}@example.test`;
  const password = `pw-${newId()}`;
  const created = await fetch(`${API_URL()}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { apikey: SERVICE(), Authorization: `Bearer ${SERVICE()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!created.ok) throw new Error(`create user: ${created.status} ${await created.text()}`);
  const { id } = (await created.json()) as { id: string };
  const signed = await fetch(`${API_URL()}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!signed.ok) throw new Error(`sign in: ${signed.status}`);
  const { access_token } = (await signed.json()) as { access_token: string };
  if (allowed) await admin().query('insert into private.allowed_accounts (user_id) values ($1)', [id]);
  return { id, email, token: access_token };
}

/** Delete an auth user through the local admin API (hard delete, so foreign-key cascades and triggers run). */
export async function deleteAuthUser(id: string): Promise<{ status: number; text: string }> {
  const r = await fetch(`${API_URL()}/auth/v1/admin/users/${id}`, {
    method: 'DELETE',
    headers: { apikey: SERVICE(), Authorization: `Bearer ${SERVICE()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ should_soft_delete: false }),
  });
  return { status: r.status, text: await r.text() };
}

export type Http = { status: number; body: unknown };
/** A Data API call as an account (or anonymously with `null`). */
export async function api(who: Account | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Http> {
  const r = await fetch(`${API_URL()}/rest/v1/${path}`, {
    method,
    headers: { apikey: ANON(), Authorization: `Bearer ${who ? who.token : ANON()}`, 'Content-Type': 'application/json', ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  return { status: r.status, body: parsed };
}
export const rpc = (who: Account | null, fn: string, args: Record<string, unknown>) => api(who, 'POST', `rpc/${fn}`, args);

/** Same call through SQL as `authenticated` with the account's claims (for overlapping transactions). */
export class UserTx {
  private constructor(readonly client: pg.PoolClient) {}
  static async begin(who: Account): Promise<UserTx> {
    const client = await admin().connect();
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: who.id, role: 'authenticated' })]);
    await client.query('set local role authenticated');
    return new UserTx(client);
  }
  async call<T = Record<string, unknown>>(fn: string, ...args: unknown[]): Promise<T> {
    const params = args.map((_, i) => `$${i + 1}`).join(', ');
    const r = await this.client.query(`select public.${fn}(${params}) as r`, args.map((a) => (a !== null && typeof a === 'object' ? JSON.stringify(a) : a)));
    return r.rows[0].r as T;
  }
  async commit() {
    try {
      await this.client.query('commit');
    } finally {
      this.client.release();
    }
  }
  async rollback() {
    try {
      await this.client.query('rollback');
    } finally {
      this.client.release();
    }
  }
}

/** Run one call in its own committed transaction as the account. */
export async function asUser<T = Record<string, unknown>>(who: Account, fn: string, ...args: unknown[]): Promise<T> {
  const tx = await UserTx.begin(who);
  try {
    const r = await tx.call<T>(fn, ...args);
    await tx.commit();
    return r;
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}

export type Op = 'insert' | 'update' | 'delete' | 'undelete' | 'replace';
export type Envelope = { op_id: string; table: EntityTableName; row_id: string; op: Op; base_revision: number | null; payload: Record<string, unknown>; payload_hash: string; local_revision: number };

/** An immutable mutation envelope (A27, F16): the fingerprint covers every semantic field, including the local
 *  revision boundary its acknowledgement will clear (= payload.revision). */
export async function envelope(table: EntityTableName, op: Op, payload: Record<string, unknown>, base: number | null, opId = newId()): Promise<Envelope> {
  const row_id = payload.id as string;
  const local_revision = payload.revision as number;
  const payload_hash = await envelopeHash({ table, row_id, op, base_revision: base, payload, local_revision });
  return { op_id: opId, table, row_id, op, base_revision: base, payload, payload_hash, local_revision };
}
export const envelopeHash = (e: { table: string; row_id: string; op: string; base_revision: number | null; payload: unknown; local_revision: number }) =>
  sha256Hex(canonicalJson({ table: e.table, row_id: e.row_id, op: e.op, base_revision: e.base_revision, payload: e.payload, local_revision: e.local_revision }));

export type Result = { op_id: string; status: 'applied' | 'conflict' | 'rejected'; reason?: string; message?: string; revision?: number; replayed?: boolean; noop?: boolean; server_row?: { revision: number; deleted: boolean; data: Record<string, unknown> } | null };
export type ApplyResponse = { results: Result[] };

/** Register a device and initialize the account through this device (fresh synthetic accounts). */
export async function readyDevice(who: Account, label = 'test device'): Promise<string> {
  const device = newId();
  await asUser(who, 'sv_register_device', PROTOCOL, device, label);
  const begin = await asUser<{ status: string; init_id?: string }>(who, 'sv_begin_initial_upload', PROTOCOL, device, false);
  if (begin.status === 'claimed') {
    const empty = await snapshotDigest([]);
    await asUser(who, 'sv_complete_initial_upload', PROTOCOL, device, begin.init_id, empty.count, empty.digest);
  }
  return device;
}

/** The client's declared snapshot for completing an initial upload (F14, F14a): count + SHA-256 of the sorted lines
 *  "table/id/<SHA-256 of the record's canonical JSON>", so completion verifies the intended contents. */
export async function snapshotDigest(rows: { table: string; row: Record<string, unknown> }[]): Promise<{ count: number; digest: string }> {
  const lines = (await Promise.all(rows.map(async (r) => `${r.table}/${r.row.id as string}/${await sha256Hex(canonicalJson(r.row))}`))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { count: lines.length, digest: await sha256Hex(lines.join('\n')) };
}

/** Push envelopes; `initId` binds an initialization upload to its claim (F14a), ordinary sync sends none. */
export async function apply(who: Account, device: string, ops: Envelope[], initId: string | null = null): Promise<Result[]> {
  const r = await asUser<ApplyResponse>(who, 'sv_apply_changes', PROTOCOL, device, ops, initId);
  return r.results;
}

/** Postgres error message of a failing promise (for `sv:` codes). */
export async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  return '(no error)';
}

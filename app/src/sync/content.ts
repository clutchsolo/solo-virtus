import { canonicalJson } from '../domain/canonical';
import { sha256HexSync } from '../domain/sha256sync';
import type { BaseRow, EntityTableName, ServerMetaRow, SyncOp } from '../data/db';

// Record content as the server sees it, and the hashes sync compares (M3C_PLAN §4–§5, A41, A46).
//
// `profile_id` is provenance, not identity (A24): two devices of one account have different local profile ids, so
// the server keeps the value the record was first written with, and each device stores its own. `revision` is a
// LOCAL counter (the server keeps its own). Neither is part of a record's content; `owner_id` is always null on
// the client. Everything else — including created_at, updated_at, deleted_at, source and schema_version — is content.

const BOOKKEEPING = ['revision', 'profile_id', 'owner_id'] as const;

/** Tables whose records are protected training history (server `entity_tables.protected`; §7.3). */
export const PROTECTED_TABLES: ReadonlySet<EntityTableName> = new Set(['sessions', 'session_exercises', 'sets', 'activities']);
/** Tables that stay on this device (O3-4: photos are not synced in M3). Their outbox entries are left untouched for a
 *  later photo-sync stage; the server has no such table. */
export const LOCAL_ONLY_TABLES: ReadonlySet<EntityTableName> = new Set(['photo_meta']);
/** Tables whose records can never change or be deleted (immutable / append-only). */
export const IMMUTABLE_TABLES: ReadonlySet<EntityTableName> = new Set(['program_versions', 'skill_stage_log']);

export function contentOf(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!(BOOKKEEPING as readonly string[]).includes(k) && v !== undefined) out[k] = v;
  return out;
}

/** SHA-256 of a record's canonical content (bookkeeping excluded): equal on every device for the same server version. */
export const contentHash = (row: Record<string, unknown>) => sha256HexSync(canonicalJson(contentOf(row)));

/** Same as contentHash but also ignoring the tombstone fields, to ask "is this the version that was deleted?". */
export const liveContentHash = (row: Record<string, unknown>) => {
  const c = contentOf(row);
  delete c.deleted_at;
  delete c.updated_at;
  return sha256HexSync(canonicalJson(c));
};

/** The payload sent to the server for a local row: its server profile_id kept, owner never claimed. */
export function toServer(row: BaseRow | Record<string, unknown>, meta: Pick<ServerMetaRow, 'server_profile_id'> | undefined): Record<string, unknown> {
  const r = row as Record<string, unknown>;
  return { ...r, profile_id: meta?.server_profile_id ?? r.profile_id, owner_id: null };
}

/** Fingerprint of every semantic envelope field; must equal the server's (`private.apply_one`, F16). */
export const envelopeHash = (e: { table: string; row_id: string; op: SyncOp; base_revision: number | null; payload: unknown; local_revision: number }) =>
  sha256HexSync(canonicalJson({ table: e.table, row_id: e.row_id, op: e.op, base_revision: e.base_revision, payload: e.payload, local_revision: e.local_revision }));

/** Bytes of a value as JSON text (what the request/record limits measure, approximately: the server measures jsonb text). */
export const jsonBytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

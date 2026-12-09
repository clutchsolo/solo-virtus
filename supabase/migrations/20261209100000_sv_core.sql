-- SOLO Virtus M3a (AUTH-11): core schema, ownership, dependency integrity, immutability, audit history, RLS.
-- Design: docs/M3_PROPOSAL.md §4.3 and §10. Synthetic data only; this migration is exercised in a disposable
-- CI database and is NOT applied to any hosted project (O3-2, O3-10).
--
-- Layout
--   public.<entity>  one table per synced entity. The full client row is kept in `data` (validated by the RPCs);
--                    typed key/parent/flag columns are GENERATED from it, so they can never disagree with it.
--                    Primary key (owner_id, id): deterministic ids never collide across accounts, and every
--                    reference resolves only inside the caller's own rows (A28).
--   private.*        bookkeeping, never exposed through the Data API.
-- Writes happen only through the security-definer RPCs (next migrations). Triggers enforce revision/txid
-- stamping, dependency integrity (A29), immutability (A5/A16) and audit history (O3-6) on EVERY write path.

create schema if not exists private;
revoke all on schema private from public;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pg_jsonschema with schema extensions;

-- Nothing created by this role in public is reachable by API roles unless granted explicitly below.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, public;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, public;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, public;

-- ---------------------------------------------------------------------------------------------------------
-- Private bookkeeping
-- ---------------------------------------------------------------------------------------------------------

-- Protocol compatibility (A33, review F13). One row with the supported protocol range, and per protocol the record
-- schema versions a client speaking it understands. A client may only write, replace or restore record schema
-- versions in its own set: an older client can never overwrite (or downgrade) a record written in a newer schema.
create table private.protocol (
  singleton boolean primary key default true check (singleton),
  min_supported int not null,
  current_version int not null,
  check (min_supported <= current_version)
);
insert into private.protocol values (true, 1, 1);
create table private.protocol_versions (
  protocol int primary key,
  record_schema_versions int[] not null check (cardinality(record_schema_versions) > 0)
);
insert into private.protocol_versions values (1, '{1}');

-- Server secret for signing pull tokens (A25). Generated in the database; never leaves it.
create table private.server_secret (
  singleton boolean primary key default true check (singleton),
  secret bytea not null default extensions.gen_random_bytes(32)
);
insert into private.server_secret default values;

-- Accounts allowed to use the sync RPCs. Production: exactly the owner (O3-3). CI: two synthetic accounts.
create table private.allowed_accounts (
  user_id uuid primary key references auth.users (id) on delete cascade,
  added_at timestamptz not null default now()
);

create table private.devices (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  label text not null check (char_length(label) between 1 and 80),
  protocol_version int not null,
  acked_cursor xid8 not null default '0',
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (owner_id, id)
);

-- Idempotency (A26): kept indefinitely during M3. `result` is written in the same transaction as the mutation.
create table private.processed_ops (
  owner_id uuid not null references auth.users (id) on delete cascade,
  op_id uuid not null,
  payload_hash text not null check (payload_hash ~ '^[0-9a-f]{64}$'),
  device_id uuid not null,
  init_id uuid, -- the initialization claim the op was sent under (null for ordinary sync)
  result jsonb,
  created_at timestamptz not null default now(),
  primary key (owner_id, op_id)
);

-- Account initialization coordination (A32).
-- Account initialization coordination (A32, review F14). Every claim gets a new init_id (and generation), so a
-- stale claim can never complete after a take-over; completion requires the claimant's declared snapshot to match
-- the server's rows exactly (count + digest), so an account is never marked initialized with records missing.
create table private.account_init (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  state text not null check (state in ('empty', 'initializing', 'initialized')),
  device_id uuid,
  init_id uuid,
  generation int not null default 0,
  completed_init_id uuid, -- the claim that completed (a lost acknowledgement is answered only for it)
  started_at timestamptz,
  completed_at timestamptz,
  check ((state = 'initializing') = (device_id is not null and init_id is not null))
);

-- Server-side audit history for actual training records (O3-6): the previous version on every change.
create table private.row_history (
  id bigint generated always as identity primary key,
  owner_id uuid not null,
  table_name text not null,
  row_id uuid not null,
  revision bigint not null,
  data jsonb not null,
  replaced_by_txid xid8 not null default pg_current_xact_id(),
  recorded_at timestamptz not null default now()
);
create index row_history_row on private.row_history (owner_id, table_name, row_id);

-- Validation schemas generated from the client's zod schemas (filled by a later, generated migration).
create table private.row_schemas (
  table_name text not null,
  schema_version int not null,
  schema jsonb not null,
  primary key (table_name, schema_version)
);
create table private.program_schemas (
  format_version int primary key,
  schema jsonb not null
);

-- The synced entity tables (photo_meta stays device-only in M3: O3-4).
create table private.entity_tables (
  name text primary key,
  ord int not null unique,
  remove_allowed boolean not null,
  update_fields text[] not null,         -- fields an ordinary `update` op may change (client TABLE_RULES)
  immutable_fields text[] not null,      -- fields no op may change once written ('*' = row is immutable)
  audited boolean not null default false -- O3-6 audit history
);
insert into private.entity_tables values
  ('programs',             1,  true,  '{name}',  '{key}',                                       false),
  ('exercises',            2,  true,  '{name}',  '{program_id,key}',                            false),
  ('program_versions',     3,  false, '{}',      '{*}',                                         false),
  ('skill_stage_log',      4,  false, '{}',      '{*}',                                         false),
  ('sessions',             5,  true,  '{notes}', '{prescription_snapshot,program_version_id}',  true),
  ('session_exercises',    6,  true,  '{}',      '{session_id}',                                true),
  ('sets',                 7,  true,  '{done}',  '{session_exercise_id}',                       true),
  ('activities',           8,  true,  '{}',      '{}',                                          true),
  ('mobility_completions', 9,  true,  '{}',      '{}',                                          false),
  ('meal_logs',            10, true,  '{name}',  '{}',                                          false),
  ('checkins',             11, true,  '{}',      '{}',                                          false),
  ('recovery_metrics',     12, true,  '{}',      '{}',                                          false),
  ('bodyweights',          13, true,  '{}',      '{}',                                          false),
  ('profile',              14, false, '{}',      '{}',                                          false),
  ('preferences',          15, false, '{values}','{}',                                          false);

-- Parent relations (client PARENTS). Enforced by lock-based triggers, not plain foreign keys, because a
-- tombstone may legitimately reference a parent the server never had (as on the client).
create table private.entity_parents (
  child text not null references private.entity_tables (name),
  field text not null,
  parent text not null references private.entity_tables (name),
  primary key (child, field)
);
insert into private.entity_parents values
  ('exercises',         'program_id',          'programs'),
  ('program_versions',  'program_id',          'programs'),
  ('skill_stage_log',   'program_version_id',  'program_versions'),
  ('sessions',          'program_version_id',  'program_versions'),
  ('session_exercises', 'session_id',          'sessions'),
  ('sets',              'session_exercise_id', 'session_exercises');

-- ---------------------------------------------------------------------------------------------------------
-- Entity tables
-- ---------------------------------------------------------------------------------------------------------
-- Common columns: owner_id (set by the RPC from auth.uid()), id, revision (server, +1 per write), txid (xid8
-- of the writing transaction: the change-feed position, A25), server_updated_at, data (the client row).

create table public.programs (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  key text generated always as (data ->> 'key') stored,
  primary key (owner_id, id),
  unique (owner_id, key),
  check (data ->> 'id' = id::text)
);
create table public.exercises (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  program_id uuid generated always as ((data ->> 'program_id')::uuid) stored,
  key text generated always as (data ->> 'key') stored,
  primary key (owner_id, id),
  unique (owner_id, program_id, key),
  check (data ->> 'id' = id::text)
);
create table public.program_versions (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  program_id uuid generated always as ((data ->> 'program_id')::uuid) stored,
  content_sha256 text generated always as (data ->> 'content_sha256') stored,
  primary key (owner_id, id),
  unique (owner_id, program_id, content_sha256),
  check (data ->> 'id' = id::text)
);
create table public.skill_stage_log (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  program_version_id uuid generated always as ((data ->> 'program_version_id')::uuid) stored,
  primary key (owner_id, id),
  check (data ->> 'id' = id::text)
);
create table public.sessions (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  program_version_id uuid generated always as ((data ->> 'program_version_id')::uuid) stored,
  primary key (owner_id, id),
  check (data ->> 'id' = id::text)
);
create table public.session_exercises (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  session_id uuid generated always as ((data ->> 'session_id')::uuid) stored,
  primary key (owner_id, id),
  check (data ->> 'id' = id::text)
);
create table public.sets (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  session_exercise_id uuid generated always as ((data ->> 'session_exercise_id')::uuid) stored,
  primary key (owner_id, id),
  check (data ->> 'id' = id::text)
);
create table public.activities (
  owner_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  revision bigint not null default 1,
  txid xid8 not null default pg_current_xact_id(),
  server_updated_at timestamptz not null default now(),
  data jsonb not null,
  deleted boolean generated always as ((data ->> 'deleted_at') is not null) stored,
  data_bytes int generated always as (pg_catalog.octet_length(data::text)) stored, -- pull page budget metadata (F18b)
  data_sha256 text not null default '', -- SHA-256 of the record's canonical JSON, set by the stamp trigger (F14a)
  primary key (owner_id, id),
  check (data ->> 'id' = id::text)
);
create table public.mobility_completions (like public.activities including all);
create table public.meal_logs (like public.activities including all);
create table public.checkins (like public.activities including all);
create table public.recovery_metrics (like public.activities including all);
create table public.bodyweights (like public.activities including all);
create table public.profile (like public.activities including all);
create table public.preferences (like public.activities including all);
-- LIKE copies columns, defaults, generated columns, checks and indexes but not foreign keys.
alter table public.mobility_completions add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.meal_logs add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.checkins add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.recovery_metrics add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.bodyweights add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.profile add foreign key (owner_id) references auth.users (id) on delete cascade;
alter table public.preferences add foreign key (owner_id) references auth.users (id) on delete cascade;

-- Change feed (pull) and manifest indexes; child lookups for dependency checks.
do $$
declare t text;
begin
  for t in select name from private.entity_tables loop
    execute format('create index %I on public.%I (owner_id, txid, id)', t || '_feed', t);
  end loop;
end $$;
create index exercises_parent on public.exercises (owner_id, program_id);
create index program_versions_parent on public.program_versions (owner_id, program_id);
create index skill_stage_log_parent on public.skill_stage_log (owner_id, program_version_id);
create index sessions_parent on public.sessions (owner_id, program_version_id);
create index session_exercises_parent on public.session_exercises (owner_id, session_id);
create index sets_parent on public.sets (owner_id, session_exercise_id);

-- ---------------------------------------------------------------------------------------------------------
-- Triggers (run on every write path, including privileged ones)
-- ---------------------------------------------------------------------------------------------------------

-- Revision, change-feed position and server time. Identity never changes.
create function private.tg_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.revision := 1;
  else
    if new.owner_id is distinct from old.owner_id or new.id is distinct from old.id then
      raise exception 'sv:immutable: a record''s owner and id never change' using errcode = 'P0001';
    end if;
    new.revision := old.revision + 1;
  end if;
  new.txid := pg_catalog.pg_current_xact_id();
  new.data_sha256 := private.sha256_hex(private.canonical_json(new.data)); -- content identity (F14a)
  new.server_updated_at := pg_catalog.now();
  return new;
end $$;

-- Tombstones only: no hard deletes on any path.
create function private.tg_no_delete() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'sv:immutable: records are never hard-deleted (tombstones only)' using errcode = 'P0001';
end $$;

-- Immutable fields and immutable tables.
create function private.tg_immutable() returns trigger
language plpgsql set search_path = '' as $$
declare f text; fields text[];
begin
  select e.immutable_fields into fields from private.entity_tables e where e.name = tg_table_name;
  if '*' = any(fields) then
    raise exception 'sv:immutable: % records can never change', tg_table_name using errcode = 'P0001';
  end if;
  foreach f in array fields loop
    if (old.data -> f) is distinct from (new.data -> f) then
      raise exception 'sv:immutable: %.% can never change', tg_table_name, f using errcode = 'P0001';
    end if;
  end loop;
  return new;
end $$;

-- A live child needs a live parent of the same owner. The parent row is locked FOR SHARE, which conflicts with
-- the FOR NO KEY UPDATE lock a parent tombstone takes, so the two serialize (A29). Under READ COMMITTED the
-- waiting side re-reads the committed state and refuses.
create function private.tg_child() returns trigger
language plpgsql set search_path = '' as $$
declare r record; v_parent uuid; v_deleted boolean;
begin
  if (new.data ->> 'deleted_at') is not null then
    return new; -- tombstones may reference anything (as on the client)
  end if;
  for r in select p.field, p.parent from private.entity_parents p where p.child = tg_table_name loop
    v_parent := (new.data ->> r.field)::uuid;
    continue when v_parent is null; -- nullable references (legacy sessions)
    if tg_op = 'UPDATE' and (old.data ->> 'deleted_at') is null
       and (old.data ->> r.field) is not distinct from (new.data ->> r.field) then
      continue; -- already live under the same parent
    end if;
    v_deleted := null;
    execute pg_catalog.format('select p.deleted from public.%I p where p.owner_id = $1 and p.id = $2 for share', r.parent)
      into v_deleted using new.owner_id, v_parent;
    if v_deleted is null then
      raise exception 'sv:parent_missing: %.% points to a % record that does not exist', tg_table_name, r.field, r.parent using errcode = 'P0001';
    elsif v_deleted then
      raise exception 'sv:parent_deleted: %.% points to a deleted % record', tg_table_name, r.field, r.parent using errcode = 'P0001';
    end if;
  end loop;
  return new;
end $$;

-- A parent can't be tombstoned while it has live children. The UPDATE already holds the parent's row lock.
create function private.tg_parent() returns trigger
language plpgsql set search_path = '' as $$
declare r record; v_has boolean;
begin
  if (new.data ->> 'deleted_at') is null or (old.data ->> 'deleted_at') is not null then
    return new;
  end if;
  for r in select p.child, p.field from private.entity_parents p where p.parent = tg_table_name loop
    execute pg_catalog.format('select exists (select 1 from public.%I c where c.owner_id = $1 and c.%I = $2 and not c.deleted)', r.child, r.field)
      into v_has using new.owner_id, new.id;
    if v_has then
      raise exception 'sv:has_live_children: this % record still has live % records', tg_table_name, r.child using errcode = 'P0001';
    end if;
  end loop;
  return new;
end $$;

-- Audit history for actual training records (O3-6): the previous version is kept on every change.
create function private.tg_history() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into private.row_history (owner_id, table_name, row_id, revision, data)
  values (old.owner_id, tg_table_name, old.id, old.revision, old.data);
  return new;
end $$;

do $$
declare t record;
begin
  for t in select e.name, e.audited, exists (select 1 from private.entity_parents p where p.child = e.name) as is_child,
                  exists (select 1 from private.entity_parents p where p.parent = e.name) as is_parent
           from private.entity_tables e loop
    execute format('create trigger a_stamp before insert or update on public.%I for each row execute function private.tg_stamp()', t.name);
    execute format('create trigger b_no_delete before delete on public.%I for each row execute function private.tg_no_delete()', t.name);
    execute format('create trigger c_immutable before update on public.%I for each row execute function private.tg_immutable()', t.name);
    if t.is_child then
      execute format('create trigger d_child before insert or update on public.%I for each row execute function private.tg_child()', t.name);
    end if;
    if t.is_parent then
      execute format('create trigger e_parent before update on public.%I for each row execute function private.tg_parent()', t.name);
    end if;
    if t.audited then
      execute format('create trigger f_history after update on public.%I for each row execute function private.tg_history()', t.name);
    end if;
    -- Truncate would bypass row triggers: forbidden for everyone except the table owner's maintenance.
    execute format('revoke truncate on public.%I from public, anon, authenticated, service_role', t.name);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Privileges and RLS (A8, A28, review F15)
-- ---------------------------------------------------------------------------------------------------------
-- Authorization is the same for direct reads and RPCs: an account must be in the allowlist. Policies need a
-- helper the `authenticated` role may call; it lives in its own schema (never exposed through the Data API, which
-- serves `public` only) and answers one question about the caller, so the allowlist itself stays private.
create schema sv_auth;
revoke all on schema sv_auth from public;
create function sv_auth.is_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.allowed_accounts a where a.user_id = auth.uid())
$$;
revoke all on function sv_auth.is_allowed() from public, anon, service_role;
grant usage on schema sv_auth to authenticated;
grant execute on function sv_auth.is_allowed() to authenticated;

-- API roles can only SELECT their own rows; every write goes through the RPCs. RLS is enabled AND forced.
-- The security-definer RPCs are owned by a role that bypasses RLS, so they never rely on it: each one checks
-- the caller and filters by owner_id explicitly.
do $$
declare t text;
begin
  for t in select name from private.entity_tables loop
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (owner_id = (select auth.uid()) and (select sv_auth.is_allowed()))', t || ': allowed owner reads own rows', t);
    -- The RPC/migration owner role (never an API role). If it lacks BYPASSRLS, forced RLS would otherwise block
    -- the RPCs' own writes; the RPCs check the caller and filter by owner_id explicitly instead (A28).
    execute format('create policy %I on public.%I for all to postgres using (true) with check (true)', t || ': rpc owner', t);
  end loop;
end $$;

revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;

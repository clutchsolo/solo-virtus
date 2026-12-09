-- SOLO Virtus M3a (AUTH-11, corrected for review findings F13–F18): the sync server contract, protocol 1.
-- docs/M3_PROPOSAL.md §10–§12. Every RPC: SECURITY DEFINER, empty search_path, fully qualified names, explicit
-- caller and owner checks (A28), protocol check before anything else happens (A33). Execute: `authenticated` only.
-- Errors raised to the client start with "sv:<code>:" so the client can react without parsing prose.

-- ---------------------------------------------------------------------------------------------------------
-- Limits (F18, F18b). Sizes are octet lengths of a record's JSON text (the stored `data_bytes` column).
--   record:   1.5 MiB, checked on the FINAL stored record of every RPC write (after merges). The largest legitimate
--             record is a program version; a large valid synthetic program measures 0.87 MB. On read, a larger
--             record (only possible by bypassing the RPCs) is reported by name, never skipped.
--   request:  2 MiB per sv_apply_changes call (one maximum record always fits).
--   page:     at most 2 MiB of record JSON per sv_pull_changes page. Because a record is at most 1.5 MiB, the first
--             record always fits, so every page is ≤ 2 MiB of record data (plus small metadata). The page is chosen
--             from metadata only (ids, positions, sizes; at most limit + 1 small entries); full records are read
--             afterwards for the chosen rows only, so intermediate memory is bounded by the same budget.
--   manifest: id/revision/flag only (≤ 5000 entries × ~80 bytes ≈ 0.4 MB).
-- ---------------------------------------------------------------------------------------------------------
create function private.max_record_bytes() returns int language sql immutable as $$ select 1572864 $$;
create function private.max_request_bytes() returns int language sql immutable as $$ select 2097152 $$;
create function private.page_budget_bytes() returns int language sql immutable as $$ select 2097152 $$;

-- ---------------------------------------------------------------------------------------------------------
-- Caller, device and token helpers (private)
-- ---------------------------------------------------------------------------------------------------------

create function private.require_caller(p_protocol int) returns uuid
language plpgsql stable set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_min int; v_cur int;
begin
  if v_uid is null then
    raise exception 'sv:not_authenticated: sign in first' using errcode = '28000';
  end if;
  if not exists (select 1 from private.allowed_accounts a where a.user_id = v_uid) then
    raise exception 'sv:not_authorized: this account may not use sync' using errcode = '42501';
  end if;
  select p.min_supported, p.current_version into v_min, v_cur from private.protocol p;
  if p_protocol is null or p_protocol < v_min or p_protocol > v_cur
     or not exists (select 1 from private.protocol_versions v where v.protocol = p_protocol) then
    raise exception 'sv:update_required: sync protocol % is not supported (supported: % to %)', p_protocol, v_min, v_cur using errcode = 'P0001';
  end if;
  return v_uid;
end $$;

-- Record schema versions a client speaking this protocol understands (F13).
create function private.client_schema_versions(p_protocol int) returns int[]
language sql stable set search_path = '' as $$
  select v.record_schema_versions from private.protocol_versions v where v.protocol = p_protocol
$$;

create function private.require_device(p_owner uuid, p_device uuid) returns private.devices
language plpgsql stable set search_path = '' as $$
declare d private.devices;
begin
  select * into d from private.devices x where x.owner_id = p_owner and x.id = p_device;
  if not found then
    raise exception 'sv:unknown_device: register this device first' using errcode = 'P0001';
  end if;
  return d;
end $$;

create function private.sign_token(p jsonb) returns text
language sql stable set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.convert_to(p::text, 'UTF8'), 'hex') || '.'
      || pg_catalog.encode(extensions.hmac(pg_catalog.convert_to(p::text, 'UTF8'), (select s.secret from private.server_secret s), 'sha256'), 'hex')
$$;

-- Verifies a server-issued token for this caller and device; raises on anything else (A25).
create function private.verify_token(p_token text, p_kind text, p_owner uuid, p_device uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v_body text; v_sig text; v_payload jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]+\.[0-9a-f]{64}$' then
    raise exception 'sv:invalid_token: malformed' using errcode = 'P0001';
  end if;
  v_body := pg_catalog.convert_from(pg_catalog.decode(pg_catalog.split_part(p_token, '.', 1), 'hex'), 'UTF8');
  v_sig := pg_catalog.split_part(p_token, '.', 2);
  if pg_catalog.encode(extensions.hmac(pg_catalog.convert_to(v_body, 'UTF8'), (select s.secret from private.server_secret s), 'sha256'), 'hex') <> v_sig then
    raise exception 'sv:invalid_token: signature' using errcode = 'P0001';
  end if;
  v_payload := v_body::jsonb;
  if v_payload ->> 'k' <> p_kind or (v_payload ->> 'o')::uuid <> p_owner or (v_payload ->> 'd')::uuid <> p_device then
    raise exception 'sv:invalid_token: not issued for this request' using errcode = 'P0001';
  end if;
  return v_payload;
end $$;

create function private.has_rows(p_owner uuid) returns boolean
language plpgsql stable set search_path = '' as $$
declare t text; v boolean;
begin
  for t in select e.name from private.entity_tables e loop
    execute pg_catalog.format('select exists (select 1 from public.%I x where x.owner_id = $1)', t) into v using p_owner;
    if v then return true; end if;
  end loop;
  return false;
end $$;

-- Count and digest of every record (live and tombstoned) the server holds for an account (F14, F14a): SHA-256 of
-- the sorted lines "<table>/<id>/<sha256 of the record's canonical JSON>" joined by "\n". The client computes the
-- same over the snapshot it intends the account to hold, so completion verifies contents, not only existence.
create function private.account_digest(p_owner uuid, out row_count bigint, out digest text)
language plpgsql stable set search_path = '' as $$
declare v_sql text;
begin
  select pg_catalog.string_agg(pg_catalog.format('select %L || ''/'' || x.id::text || ''/'' || x.data_sha256 as line from public.%I x where x.owner_id = $1', e.name, e.name), ' union all ')
    into v_sql from private.entity_tables e;
  execute 'select count(*), private.sha256_hex(coalesce(pg_catalog.string_agg(u.line, E''\n'' order by u.line collate "C"), '''')) from (' || v_sql || ') u'
    into row_count, digest using p_owner;
end $$;

create function private.current_row(p_owner uuid, p_table text, p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v jsonb;
begin
  execute pg_catalog.format('select pg_catalog.jsonb_build_object(''revision'', x.revision, ''deleted'', x.deleted, ''data'', x.data) from public.%I x where x.owner_id = $1 and x.id = $2', p_table)
    into v using p_owner, p_id;
  return v; -- null when absent
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- One mutation (A26, A27, A29, A33; F13, F16, F18). Returns the result object; never partially applies.
-- ---------------------------------------------------------------------------------------------------------
create function private.apply_op(p_owner uuid, p_versions int[], e jsonb, p_server_hash text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_table text := e ->> 'table'; v_op text := e ->> 'op'; v_row uuid; v_base bigint; v_payload jsonb := e -> 'payload';
  rule private.entity_tables; v_issue text; cur_rev bigint; cur_del boolean; cur_data jsonb; v_rev bigint; k text; v_new jsonb;
  v_schema int; cur_schema int;
  res jsonb := pg_catalog.jsonb_build_object('op_id', e ->> 'op_id', 'table', e ->> 'table', 'row_id', e ->> 'row_id', 'local_revision', e -> 'local_revision');
begin
  -- Envelope (A27, F16).
  select * into rule from private.entity_tables t where t.name = v_table;
  if not found then return res || '{"status":"rejected","reason":"invalid","message":"unknown table"}'::jsonb; end if;
  if coalesce(e ->> 'row_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return res || '{"status":"rejected","reason":"invalid","message":"row_id is not a valid id"}'::jsonb;
  end if;
  v_row := (e ->> 'row_id')::uuid;
  if v_op is null or v_op not in ('insert', 'update', 'delete', 'undelete', 'replace') then
    return res || '{"status":"rejected","reason":"invalid","message":"unknown operation"}'::jsonb;
  end if;
  if pg_catalog.jsonb_typeof(e -> 'base_revision') = 'null' or not e ? 'base_revision' then
    v_base := null;
  elsif pg_catalog.jsonb_typeof(e -> 'base_revision') = 'number' and (e ->> 'base_revision') ~ '^[1-9][0-9]{0,17}$' then
    v_base := (e ->> 'base_revision')::bigint;
  else
    return res || '{"status":"rejected","reason":"invalid","message":"base_revision must be null or a positive integer"}'::jsonb;
  end if;
  if coalesce(e ->> 'payload_hash', '') <> p_server_hash then
    return res || '{"status":"rejected","reason":"payload_hash_mismatch","message":"the payload hash does not match the canonical envelope"}'::jsonb;
  end if;
  if pg_catalog.jsonb_typeof(v_payload) <> 'object' or v_payload ->> 'id' is distinct from v_row::text then
    return res || '{"status":"rejected","reason":"invalid","message":"payload.id must equal row_id"}'::jsonb;
  end if;
  -- The acknowledgement boundary is the local revision this envelope carries (F16).
  if pg_catalog.jsonb_typeof(e -> 'local_revision') is distinct from 'number' or (e ->> 'local_revision') !~ '^[1-9][0-9]{0,9}$'
     or (e -> 'local_revision') is distinct from (v_payload -> 'revision') then
    return res || '{"status":"rejected","reason":"invalid","message":"local_revision must equal payload.revision"}'::jsonb;
  end if;
  if pg_catalog.octet_length(v_payload::text) > private.max_record_bytes() then
    return res || '{"status":"rejected","reason":"too_large","message":"a single record may be at most 1.5 MiB"}'::jsonb;
  end if;

  -- Record schema version this client may write (F13), then validation (O3-8).
  v_schema := case when (v_payload ->> 'schema_version') ~ '^[0-9]{1,6}$' then (v_payload ->> 'schema_version')::int end;
  if v_schema is null or not (v_schema = any (p_versions)) then
    return res || '{"status":"rejected","reason":"update_required","message":"this record schema version is not supported by the client protocol"}'::jsonb;
  end if;
  v_issue := private.validate_row(p_owner, v_table, v_payload);
  if v_issue is not null then
    return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'invalid', 'message', v_issue);
  end if;

  begin
    execute pg_catalog.format('select x.revision, x.deleted, x.data from public.%I x where x.owner_id = $1 and x.id = $2 for update', v_table)
      into cur_rev, cur_del, cur_data using p_owner, v_row;
    cur_schema := (cur_data ->> 'schema_version')::int;

    if v_op = 'insert' then
      if v_base is not null then return res || '{"status":"rejected","reason":"invalid","message":"an insert has no base revision"}'::jsonb; end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'::jsonb; end if;
      if cur_rev is not null then
        return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', case when cur_del then 'deleted' else 'exists' end);
      end if;
      execute pg_catalog.format('insert into public.%I (owner_id, id, data) values ($1, $2, $3) returning revision', v_table)
        into v_rev using p_owner, v_row, v_payload;

    elsif v_op = 'delete' then
      if not rule.remove_allowed then return res || '{"status":"rejected","reason":"not_allowed","message":"records of this kind are never deleted"}'::jsonb; end if;
      if v_payload ->> 'deleted_at' is null then return res || '{"status":"rejected","reason":"invalid","message":"a delete must set deleted_at"}'::jsonb; end if;
      if cur_rev is null then
        if v_base is not null then return res || '{"status":"conflict","reason":"not_found"}'::jsonb; end if;
        -- A tombstone for a record the server never had (kept, as on the client: F7).
        execute pg_catalog.format('insert into public.%I (owner_id, id, data) values ($1, $2, $3) returning revision', v_table)
          into v_rev using p_owner, v_row, v_payload;
      else
        if cur_rev is distinct from v_base then return res || '{"status":"conflict","reason":"stale"}'::jsonb; end if;
        if cur_del then return res || pg_catalog.jsonb_build_object('status', 'applied', 'revision', cur_rev, 'noop', true); end if;
        -- Every field the client sends (other than the tombstone bookkeeping) must equal the stored value.
        for k in select pg_catalog.jsonb_object_keys(v_payload) loop
          if k not in ('deleted_at', 'updated_at', 'revision', 'schema_version') and (v_payload -> k) is distinct from (cur_data -> k) then
            return res || '{"status":"rejected","reason":"not_allowed","message":"a delete may only set deleted_at"}'::jsonb;
          end if;
        end loop;
        -- Merge: the stored schema version and any fields this client doesn't know are kept (F13) ...
        v_new := cur_data || pg_catalog.jsonb_build_object('deleted_at', v_payload -> 'deleted_at', 'updated_at', v_payload -> 'updated_at', 'revision', v_payload -> 'revision');
        -- ... and the FINAL record must be valid and within the record limit (F13a, F18a).
        if pg_catalog.octet_length(v_new::text) > private.max_record_bytes() then
          return res || '{"status":"rejected","reason":"too_large","message":"the resulting record would exceed 1.5 MiB"}'::jsonb;
        end if;
        v_issue := private.validate_row(p_owner, v_table, v_new);
        if v_issue is not null then
          return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'invalid', 'message', 'the deleted record would be invalid: ' || v_issue);
        end if;
        execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
          into v_rev using p_owner, v_row, v_new;
      end if;

    elsif v_op = 'update' then
      if cur_rev is null then return res || '{"status":"conflict","reason":"not_found"}'::jsonb; end if;
      if cur_del then return res || '{"status":"conflict","reason":"deleted"}'::jsonb; end if;
      if cur_rev is distinct from v_base then return res || '{"status":"conflict","reason":"stale"}'::jsonb; end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'::jsonb; end if;
      for k in select pg_catalog.jsonb_object_keys(v_payload) loop
        if k <> 'schema_version' and (v_payload -> k) is distinct from (cur_data -> k) and not (k = any (rule.update_fields || array['updated_at', 'revision'])) then
          return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'not_allowed', 'message', k || ' cannot be changed by an update');
        end if;
      end loop;
      -- Merge: the stored schema version and fields this client doesn't send are kept (A33, F13) ...
      v_new := cur_data || (select pg_catalog.jsonb_object_agg(x.key, x.value) from pg_catalog.jsonb_each(v_payload) x
                            where x.key = any (rule.update_fields || array['updated_at', 'revision']));
      -- ... and the FINAL record must be within the record limit and valid in its own schema version (F13a, F18a).
      if pg_catalog.octet_length(v_new::text) > private.max_record_bytes() then
        return res || '{"status":"rejected","reason":"too_large","message":"the resulting record would exceed 1.5 MiB"}'::jsonb;
      end if;
      v_issue := private.validate_row(p_owner, v_table, v_new);
      if v_issue is not null then
        return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'invalid', 'message', 'the updated record would be invalid: ' || v_issue);
      end if;
      execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
        into v_rev using p_owner, v_row, v_new;

    else -- undelete or replace: whole-record writes
      if cur_rev is null then return res || '{"status":"conflict","reason":"not_found"}'::jsonb; end if;
      if v_op = 'undelete' and not cur_del then return res || '{"status":"conflict","reason":"not_deleted"}'::jsonb; end if;
      if v_op = 'replace' and cur_del then return res || '{"status":"conflict","reason":"deleted"}'::jsonb; end if;
      if v_op = 'undelete' and not rule.remove_allowed then return res || '{"status":"rejected","reason":"not_allowed","message":"records of this kind are never deleted"}'::jsonb; end if;
      if cur_rev is distinct from v_base then return res || '{"status":"conflict","reason":"stale"}'::jsonb; end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'::jsonb; end if;
      -- F13: a client may only replace a record whose stored schema version it understands, and never downgrade it.
      if not (cur_schema = any (p_versions)) then
        return res || '{"status":"rejected","reason":"update_required","message":"the stored record uses a newer schema than this client understands"}'::jsonb;
      end if;
      if v_schema < cur_schema then
        return res || '{"status":"rejected","reason":"schema_downgrade","message":"a record can not be rewritten in an older schema version"}'::jsonb;
      end if;
      execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
        into v_rev using p_owner, v_row, v_payload;
    end if;
  exception
    when unique_violation then
      return res || '{"status":"conflict","reason":"duplicate_key"}'::jsonb;
    when sqlstate 'P0001' then
      if sqlerrm like 'sv:immutable%' then
        return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'immutable', 'message', pg_catalog.substr(sqlerrm, 14));
      elsif sqlerrm like 'sv:parent_missing%' or sqlerrm like 'sv:parent_deleted%' or sqlerrm like 'sv:has_live_children%' then
        return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', pg_catalog.split_part(pg_catalog.substr(sqlerrm, 4), ':', 1), 'message', sqlerrm);
      end if;
      raise;
  end;
  return res || pg_catalog.jsonb_build_object('status', 'applied', 'revision', v_rev);
end $$;

-- Idempotent wrapper (A26, F16): claim the op id with the server-computed fingerprint of EVERY semantic envelope
-- field (table, row id, operation, base revision, payload and the local revision acknowledgement boundary), apply,
-- and store the result, all in the caller's transaction. A concurrent duplicate waits on the primary key, then
-- returns the stored result. On replay only `replayed` (added) and `server_row` (current state, for conflicts)
-- differ from the original response; every other field is the stored one.
create function private.apply_one(p_owner uuid, p_device uuid, p_versions int[], p_init_id uuid, e jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_op_id uuid; v_hash text; v_prev private.processed_ops; v_res jsonb; v_cur jsonb;
begin
  if pg_catalog.jsonb_typeof(e) <> 'object' or coalesce(e ->> 'op_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'sv:invalid_request: every operation needs a valid op_id' using errcode = 'P0001';
  end if;
  v_op_id := (e ->> 'op_id')::uuid;
  v_hash := private.sha256_hex(private.canonical_json(pg_catalog.jsonb_build_object(
    'table', e -> 'table', 'row_id', e -> 'row_id', 'op', e -> 'op',
    'base_revision', coalesce(e -> 'base_revision', 'null'::jsonb), 'payload', coalesce(e -> 'payload', 'null'::jsonb),
    'local_revision', coalesce(e -> 'local_revision', 'null'::jsonb))));

  insert into private.processed_ops (owner_id, op_id, payload_hash, device_id, init_id) values (p_owner, v_op_id, v_hash, p_device, p_init_id)
  on conflict (owner_id, op_id) do nothing;
  if not found then
    select * into v_prev from private.processed_ops x where x.owner_id = p_owner and x.op_id = v_op_id;
    if v_prev.payload_hash <> v_hash then
      return pg_catalog.jsonb_build_object('op_id', v_op_id, 'status', 'rejected', 'reason', 'op_id_reused',
                                           'message', 'this operation id was already used for a different change');
    end if;
    v_res := v_prev.result || '{"replayed":true}'::jsonb;
  else
    v_res := private.apply_op(p_owner, p_versions, e, v_hash);
    if v_res ->> 'reason' = 'update_required' then
      -- Not a final outcome (F13): the change stays pending on the device and may be sent again, under the same op id,
      -- once the client speaks a newer protocol. So the claim is released instead of recording the refusal.
      delete from private.processed_ops x where x.owner_id = p_owner and x.op_id = v_op_id;
    else
      update private.processed_ops x set result = v_res where x.owner_id = p_owner and x.op_id = v_op_id;
    end if;
  end if;
  if v_res ->> 'status' = 'conflict' then
    v_cur := private.current_row(p_owner, v_res ->> 'table', (v_res ->> 'row_id')::uuid);
    v_res := v_res || pg_catalog.jsonb_build_object('server_row', v_cur);
  end if;
  return v_res;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Public RPCs (protocol 1)
-- ---------------------------------------------------------------------------------------------------------

create function public.sv_register_device(p_protocol int, p_device_id uuid, p_label text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); d private.devices;
begin
  if p_device_id is null or p_label is null or pg_catalog.char_length(p_label) not between 1 and 80 then
    raise exception 'sv:invalid_request: a device id and a label of 1 to 80 characters are required' using errcode = 'P0001';
  end if;
  insert into private.devices (owner_id, id, label, protocol_version) values (v_uid, p_device_id, p_label, p_protocol)
  on conflict (owner_id, id) do update set label = excluded.label, protocol_version = excluded.protocol_version, last_seen = pg_catalog.now()
  returning * into d;
  return pg_catalog.jsonb_build_object('device_id', d.id, 'acked_cursor', d.acked_cursor::text);
end $$;

create function public.sv_account_status(p_protocol int) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; p private.protocol; v_state text; v_count bigint; v_digest text;
begin
  select * into ai from private.account_init x where x.owner_id = v_uid;
  v_state := coalesce(ai.state, case when private.has_rows(v_uid) then 'initialized' else 'empty' end);
  select * into p from private.protocol;
  select d.row_count, d.digest into v_count, v_digest from private.account_digest(v_uid) d;
  return pg_catalog.jsonb_build_object('state', v_state, 'initializing_device', ai.device_id, 'init_id', ai.init_id,
    'generation', coalesce(ai.generation, 0), 'started_at', ai.started_at, 'row_count', v_count, 'digest', v_digest,
    'protocol', pg_catalog.jsonb_build_object('min_supported', p.min_supported, 'current', p.current_version,
                                              'schema_versions', private.client_schema_versions(p_protocol)));
end $$;

-- A32, F14: exactly one device may initialize an empty account at a time. Each claim gets a new init_id and
-- generation. The same device re-claiming resumes its claim; another device needs an explicit take-over, after
-- which the old claim can neither upload nor complete. Records already accepted are always kept: the response
-- reports how many exist, so the claimant knows it must reconcile (download them) before it can complete.
create function public.sv_begin_initial_upload(p_protocol int, p_device_id uuid, p_take_over boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; v_init uuid; v_count bigint;
begin
  perform private.require_device(v_uid, p_device_id);
  insert into private.account_init (owner_id, state) values (v_uid, 'empty') on conflict (owner_id) do nothing;
  select * into ai from private.account_init x where x.owner_id = v_uid for update;
  if ai.state = 'empty' and private.has_rows(v_uid) then
    update private.account_init x set state = 'initialized', completed_at = pg_catalog.now() where x.owner_id = v_uid;
    return '{"status":"has_data"}'::jsonb;
  elsif ai.state = 'initialized' then
    return '{"status":"has_data"}'::jsonb;
  end if;
  select d.row_count into v_count from private.account_digest(v_uid) d;
  if ai.state = 'initializing' and ai.device_id = p_device_id then
    return pg_catalog.jsonb_build_object('status', 'resumed', 'init_id', ai.init_id, 'generation', ai.generation, 'existing_rows', v_count);
  elsif ai.state = 'initializing' and not coalesce(p_take_over, false) then
    return pg_catalog.jsonb_build_object('status', 'in_progress_elsewhere', 'device_id', ai.device_id, 'started_at', ai.started_at, 'existing_rows', v_count);
  end if;
  v_init := extensions.gen_random_uuid();
  update private.account_init x set state = 'initializing', device_id = p_device_id, init_id = v_init,
         generation = x.generation + 1, started_at = pg_catalog.now()
  where x.owner_id = v_uid;
  return pg_catalog.jsonb_build_object('status', 'claimed', 'init_id', v_init, 'generation', ai.generation + 1,
                                       'taken_over', ai.state = 'initializing', 'existing_rows', v_count);
end $$;

-- F14/F14a: completion is accepted only for the CURRENT claim (init_id), and only when the claimant's declared snapshot
-- (record count + digest of "<table>/<id>/<content sha256>" lines) equals what the server now holds. Any missing upload, or any
-- record accepted from an earlier claim that the claimant hasn't reconciled, keeps the account initializing.
-- The FOR UPDATE lock waits for in-flight uploads of this account (they hold it FOR SHARE), so the comparison sees
-- every committed upload.
create function public.sv_complete_initial_upload(p_protocol int, p_device_id uuid, p_init_id uuid, p_row_count bigint, p_digest text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; v_count bigint; v_digest text;
begin
  perform private.require_device(v_uid, p_device_id);
  select * into ai from private.account_init x where x.owner_id = v_uid for update;
  if not found or ai.state = 'empty' then
    raise exception 'sv:not_initializing: no initial upload is in progress' using errcode = 'P0001';
  end if;
  if ai.state = 'initialized' then
    if ai.completed_init_id is not distinct from p_init_id and p_init_id is not null then
      return '{"status":"initialized"}'::jsonb; -- a lost acknowledgement of THIS claim's successful completion
    end if;
    raise exception 'sv:stale_initialization: the account was initialized by another claim; reconcile by downloading' using errcode = 'P0001';
  end if;
  if ai.device_id <> p_device_id or ai.init_id is distinct from p_init_id then
    raise exception 'sv:stale_initialization: this claim was taken over or replaced; nothing was changed' using errcode = 'P0001';
  end if;
  select d.row_count, d.digest into v_count, v_digest from private.account_digest(v_uid) d;
  if p_row_count is distinct from v_count or p_digest is distinct from v_digest then
    return pg_catalog.jsonb_build_object('status', 'incomplete', 'server_row_count', v_count, 'server_digest', v_digest,
      'message', 'the server does not yet hold exactly the declared snapshot; upload or download the difference and try again');
  end if;
  update private.account_init x set state = 'initialized', device_id = null, init_id = null, completed_init_id = p_init_id, completed_at = pg_catalog.now() where x.owner_id = v_uid;
  return pg_catalog.jsonb_build_object('status', 'initialized', 'row_count', v_count);
end $$;

-- F14a: initialization uploads name the current claim (p_init_id) and come from its device; ordinary sync (after
-- initialization) names none. A delayed upload of a superseded claim, including one from the same device after it
-- claimed again, is refused as stale; nothing is applied.
create function public.sv_apply_changes(p_protocol int, p_device_id uuid, p_ops jsonb, p_init_id uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; op jsonb; v_results jsonb := '[]'::jsonb;
        v_versions int[] := private.client_schema_versions(p_protocol);
begin
  perform private.require_device(v_uid, p_device_id);
  if pg_catalog.jsonb_typeof(p_ops) is distinct from 'array' or pg_catalog.jsonb_array_length(p_ops) not between 1 and 500 then
    raise exception 'sv:invalid_request: send between 1 and 500 operations' using errcode = 'P0001';
  end if;
  if pg_catalog.octet_length(p_ops::text) > private.max_request_bytes() then
    raise exception 'sv:payload_too_large: at most 2 MiB per request' using errcode = 'P0001';
  end if;
  select * into ai from private.account_init x where x.owner_id = v_uid for share;
  if not found or ai.state = 'empty' then
    raise exception 'sv:not_initialized: begin the initial upload (or download) first' using errcode = 'P0001';
  elsif ai.state = 'initialized' then
    if p_init_id is not null then
      raise exception 'sv:stale_initialization: the account is already initialized; this initialization upload was not applied' using errcode = 'P0001';
    end if;
  elsif p_init_id is null then
    raise exception 'sv:not_initialized: the account is being initialized; only the current claim may upload' using errcode = 'P0001';
  elsif p_init_id <> ai.init_id or ai.device_id <> p_device_id then
    raise exception 'sv:stale_initialization: this initialization claim was superseded; nothing was applied' using errcode = 'P0001';
  end if;
  for op in select * from pg_catalog.jsonb_array_elements(p_ops) loop
    v_results := v_results || pg_catalog.jsonb_build_array(private.apply_one(v_uid, p_device_id, v_versions, p_init_id, op));
  end loop;
  -- No device bookkeeping here: a row lock on the device would make its pushes and acknowledgements wait for
  -- each other. last_seen is updated by sv_register_device and sv_ack_pull.
  return pg_catalog.jsonb_build_object('protocol', p_protocol, 'results', v_results);
end $$;

-- A25 + F17 + F18: transaction-watermark state feed. The first page fixes W = oldest running transaction id; every
-- transaction below W has finished. Rows with since <= txid < W are returned ordered by (txid, rank, id) where, inside
-- one transaction, live records come parents-first (rank = dependency order) and tombstones children-first
-- (rank = 100 - dependency order). Pages stop at the row-count limit or the 2 MiB byte budget; a record larger than
-- the record limit is reported, never skipped. Later pages and the acknowledgement carry W and the exact position in
-- server-signed tokens.
create function public.sv_pull_changes(p_protocol int, p_device_id uuid, p_since text default null, p_page_token text default null, p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_caller(p_protocol); d private.devices; tok jsonb;
  v_since xid8; v_w xid8; a_txid xid8; a_rank int; a_id uuid; v_sql text; v_all jsonb; v_sel jsonb := '[]'::jsonb; v_rows jsonb;
  r jsonb; v_bytes bigint := 0; v_size int; v_more boolean := false; v_last jsonb;
begin
  d := private.require_device(v_uid, p_device_id);
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'sv:invalid_request: limit must be 1 to 1000' using errcode = 'P0001';
  end if;
  if p_page_token is null then
    if p_since is null or p_since !~ '^[0-9]{1,20}$' then
      raise exception 'sv:invalid_cursor: since must be a cursor issued by the server (or 0)' using errcode = 'P0001';
    end if;
    v_since := p_since::xid8;
    if v_since <> '0'::xid8 and v_since > d.acked_cursor then
      raise exception 'sv:invalid_cursor: since is ahead of this device''s acknowledged position' using errcode = 'P0001';
    end if;
    v_w := pg_catalog.pg_snapshot_xmin(pg_catalog.pg_current_snapshot());
  else
    tok := private.verify_token(p_page_token, 'page', v_uid, p_device_id);
    v_since := (tok ->> 's')::xid8; v_w := (tok ->> 'w')::xid8;
    a_txid := (tok ->> 'at')::xid8; a_rank := (tok ->> 'ar')::int; a_id := (tok ->> 'ai')::uuid;
  end if;

  -- 1. Candidates from metadata only: position and size, never the record itself (F18b).
  select pg_catalog.string_agg(pg_catalog.format(
    '(select %L::text as t, x.id, x.txid, (case when x.deleted then %s else %s end) as rank, x.data_bytes as bytes from public.%I x '
    'where x.owner_id = $1 and x.txid >= $2 and x.txid < $3 '
    'and ($4::xid8 is null or (x.txid, (case when x.deleted then %s else %s end), x.id) > ($4::xid8, $5::int, $6::uuid)) '
    'order by x.txid, rank, x.id limit $7)', e.name, 100 - e.ord, e.ord, e.name, 100 - e.ord, e.ord), ' union all ' order by e.ord)
    into v_sql from private.entity_tables e;
  execute 'select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''t'', u.t, ''id'', u.id, ''txid'', u.txid::text, ''rank'', u.rank, ''bytes'', u.bytes) '
          'order by u.txid, u.rank, u.id), ''[]''::jsonb) from (select * from (' || v_sql || ') w order by w.txid, w.rank, w.id limit $7) u'
    into v_all using v_uid, v_since, v_w, a_txid, a_rank, a_id, p_limit + 1;

  -- 2. Choose the page within the row limit and the byte budget.
  for r in select * from pg_catalog.jsonb_array_elements(v_all) loop
    if pg_catalog.jsonb_array_length(v_sel) = p_limit then v_more := true; exit; end if;
    v_size := (r ->> 'bytes')::int;
    if v_size > private.max_record_bytes() then
      if pg_catalog.jsonb_array_length(v_sel) = 0 then
        raise exception 'sv:record_too_large: %/% is % bytes, above the % byte record limit; it was not skipped and the cursor did not move',
          r ->> 't', r ->> 'id', v_size, private.max_record_bytes() using errcode = 'P0001';
      end if;
      v_more := true; exit; -- deliver what precedes it; the next page reports it
    end if;
    if v_bytes + v_size > private.page_budget_bytes() then
      v_more := true; exit;
    end if;
    v_sel := v_sel || pg_catalog.jsonb_build_array(r || pg_catalog.jsonb_build_object('ord', pg_catalog.jsonb_array_length(v_sel)));
    v_bytes := v_bytes + v_size;
    v_last := r;
  end loop;

  -- 3. Read the full records for the chosen rows only. A row rewritten since step 1 now has a txid >= W (every
  --    transaction below W had finished), so it is left out here and delivered by the next session.
  select pg_catalog.string_agg(pg_catalog.format(
    'select s.ord, %L::text as t, x.id, x.txid, x.revision, x.deleted, x.data from pg_catalog.jsonb_to_recordset($1) as s(t text, id uuid, txid text, ord int) '
    'join public.%I x on x.owner_id = $2 and x.id = s.id and x.txid = s.txid::xid8 where s.t = %L', e.name, e.name, e.name), ' union all ' order by e.ord)
    into v_sql from private.entity_tables e;
  execute 'select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''table'', u.t, ''id'', u.id, ''txid'', u.txid::text, '
          '''revision'', u.revision, ''deleted'', u.deleted, ''data'', u.data) order by u.ord), ''[]''::jsonb) from (' || v_sql || ') u'
    into v_rows using v_sel, v_uid;

  if v_more then
    return pg_catalog.jsonb_build_object('rows', v_rows, 'watermark', v_w::text, 'page_bytes', v_bytes, 'next_page_token',
      private.sign_token(pg_catalog.jsonb_build_object('k', 'page', 'o', v_uid, 'd', p_device_id, 's', v_since::text, 'w', v_w::text,
                                                      'at', v_last ->> 'txid', 'ar', (v_last ->> 'rank')::int, 'ai', v_last ->> 'id')));
  end if;
  return pg_catalog.jsonb_build_object('rows', v_rows, 'watermark', v_w::text, 'page_bytes', v_bytes, 'next_page_token', null,
    'ack_token', private.sign_token(pg_catalog.jsonb_build_object('k', 'ack', 'o', v_uid, 'd', p_device_id, 'w', v_w::text)));
end $$;

-- The client acknowledges only after applying (or durably deferring) every page; the device cursor then moves to
-- that W, never back.
create function public.sv_ack_pull(p_protocol int, p_device_id uuid, p_ack_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); tok jsonb; v_cursor xid8;
begin
  perform private.require_device(v_uid, p_device_id);
  tok := private.verify_token(p_ack_token, 'ack', v_uid, p_device_id);
  update private.devices x set acked_cursor = greatest(x.acked_cursor, (tok ->> 'w')::xid8), last_seen = pg_catalog.now()
  where x.owner_id = v_uid and x.id = p_device_id returning x.acked_cursor into v_cursor;
  return pg_catalog.jsonb_build_object('acked_cursor', v_cursor::text);
end $$;

-- Full reconciliation (cursor lost or corrupt): every row's id, revision and tombstone flag, by id. Entries are
-- fixed-size (≤ ~80 bytes), so the row limit bounds the response (≤ 5000 × 80 bytes ≈ 0.4 MB).
create function public.sv_list_manifest(p_protocol int, p_table text, p_after uuid default null, p_limit int default 1000) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); v_rows jsonb;
begin
  if not exists (select 1 from private.entity_tables e where e.name = p_table) then
    raise exception 'sv:invalid_request: unknown table' using errcode = 'P0001';
  end if;
  if p_limit is null or p_limit not between 1 and 5000 then
    raise exception 'sv:invalid_request: limit must be 1 to 5000' using errcode = 'P0001';
  end if;
  execute pg_catalog.format('select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''id'', u.id, ''revision'', u.revision, ''deleted'', u.deleted) order by u.id), ''[]''::jsonb) '
                            'from (select x.id, x.revision, x.deleted from public.%I x where x.owner_id = $1 and ($2::uuid is null or x.id > $2) order by x.id limit $3) u', p_table)
    into v_rows using v_uid, p_after, p_limit;
  return pg_catalog.jsonb_build_object('rows', v_rows,
    'next_after', case when pg_catalog.jsonb_array_length(v_rows) = p_limit then v_rows -> (p_limit - 1) ->> 'id' end);
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Function privileges: only the RPCs above, only for signed-in users (A28). Private helpers: nobody.
-- ---------------------------------------------------------------------------------------------------------
revoke all on all functions in schema private from public, anon, authenticated, service_role;
do $$
declare f text;
begin
  for f in select p.oid::regprocedure::text from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'public' and p.proname like 'sv\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

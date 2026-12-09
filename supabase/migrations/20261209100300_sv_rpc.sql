-- SOLO Virtus M3a (AUTH-11): the sync server contract, protocol 1. docs/M3_PROPOSAL.md §10.
-- Every RPC: SECURITY DEFINER, empty search_path, fully qualified names, explicit caller and owner checks (A28),
-- protocol check before anything else happens (A33). Execute is granted to `authenticated` only.
-- Errors raised to the client start with "sv:<code>:" so the client can react without parsing prose.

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
  if p_protocol is null or p_protocol < v_min or p_protocol > v_cur then
    raise exception 'sv:update_required: sync protocol % is not supported (supported: % to %)', p_protocol, v_min, v_cur using errcode = 'P0001';
  end if;
  return v_uid;
end $$;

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

create function private.current_row(p_owner uuid, p_table text, p_id uuid) returns jsonb
language plpgsql stable set search_path = '' as $$
declare v jsonb;
begin
  execute pg_catalog.format('select pg_catalog.jsonb_build_object(''revision'', x.revision, ''deleted'', x.deleted, ''data'', x.data) from public.%I x where x.owner_id = $1 and x.id = $2', p_table)
    into v using p_owner, p_id;
  return v; -- null when absent
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- One mutation (A26, A27, A29, A33). Returns the result object; never partially applies.
-- ---------------------------------------------------------------------------------------------------------
create function private.apply_op(p_owner uuid, e jsonb, p_server_hash text) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_table text := e ->> 'table'; v_op text := e ->> 'op'; v_row uuid; v_base bigint; v_payload jsonb := e -> 'payload';
  rule private.entity_tables; v_issue text; cur_rev bigint; cur_del boolean; cur_data jsonb; v_rev bigint; k text; v_new jsonb;
  v_max_schema int;
  res jsonb := pg_catalog.jsonb_build_object('op_id', e ->> 'op_id', 'table', e ->> 'table', 'row_id', e ->> 'row_id', 'local_revision', e -> 'local_revision');
begin
  -- Envelope (A27).
  select * into rule from private.entity_tables t where t.name = v_table;
  if not found then return res || '{"status":"rejected","reason":"invalid","message":"unknown table"}'; end if;
  if coalesce(e ->> 'row_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return res || '{"status":"rejected","reason":"invalid","message":"row_id is not a valid id"}';
  end if;
  v_row := (e ->> 'row_id')::uuid;
  if v_op is null or v_op not in ('insert', 'update', 'delete', 'undelete', 'replace') then
    return res || '{"status":"rejected","reason":"invalid","message":"unknown operation"}';
  end if;
  if pg_catalog.jsonb_typeof(e -> 'base_revision') = 'null' or not e ? 'base_revision' then
    v_base := null;
  elsif pg_catalog.jsonb_typeof(e -> 'base_revision') = 'number' and (e ->> 'base_revision') ~ '^[1-9][0-9]{0,17}$' then
    v_base := (e ->> 'base_revision')::bigint;
  else
    return res || '{"status":"rejected","reason":"invalid","message":"base_revision must be null or a positive integer"}';
  end if;
  if coalesce(e ->> 'payload_hash', '') <> p_server_hash then
    return res || '{"status":"rejected","reason":"payload_hash_mismatch","message":"the payload hash does not match the canonical envelope"}';
  end if;
  if pg_catalog.jsonb_typeof(v_payload) <> 'object' or v_payload ->> 'id' is distinct from v_row::text then
    return res || '{"status":"rejected","reason":"invalid","message":"payload.id must equal row_id"}';
  end if;

  -- Record validation (O3-8) and supported schema versions (A33).
  v_issue := private.validate_row(p_owner, v_table, v_payload);
  if v_issue is not null then
    return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'invalid', 'message', v_issue);
  end if;
  select max(s) into v_max_schema from private.protocol p, unnest(p.supported_schema_versions) s;
  if (v_payload ->> 'schema_version')::int > v_max_schema then
    return res || '{"status":"rejected","reason":"update_required","message":"record schema version not supported"}';
  end if;

  begin
    execute pg_catalog.format('select x.revision, x.deleted, x.data from public.%I x where x.owner_id = $1 and x.id = $2 for update', v_table)
      into cur_rev, cur_del, cur_data using p_owner, v_row;

    if v_op = 'insert' then
      if v_base is not null then return res || '{"status":"rejected","reason":"invalid","message":"an insert has no base revision"}'; end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'; end if;
      if cur_rev is not null then
        return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', case when cur_del then 'deleted' else 'exists' end);
      end if;
      execute pg_catalog.format('insert into public.%I (owner_id, id, data) values ($1, $2, $3) returning revision', v_table)
        into v_rev using p_owner, v_row, v_payload;

    elsif v_op = 'delete' then
      if not rule.remove_allowed then return res || '{"status":"rejected","reason":"not_allowed","message":"records of this kind are never deleted"}'; end if;
      if v_payload ->> 'deleted_at' is null then return res || '{"status":"rejected","reason":"invalid","message":"a delete must set deleted_at"}'; end if;
      if cur_rev is null then
        if v_base is not null then return res || '{"status":"conflict","reason":"not_found"}'; end if;
        -- A tombstone for a record the server never had (kept, as on the client: F7).
        execute pg_catalog.format('insert into public.%I (owner_id, id, data) values ($1, $2, $3) returning revision', v_table)
          into v_rev using p_owner, v_row, v_payload;
      else
        if cur_rev is distinct from v_base then return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', 'stale'); end if;
        if cur_del then return res || pg_catalog.jsonb_build_object('status', 'applied', 'revision', cur_rev, 'noop', true); end if;
        if (cur_data - 'deleted_at' - 'updated_at' - 'revision') is distinct from (v_payload - 'deleted_at' - 'updated_at' - 'revision') then
          return res || '{"status":"rejected","reason":"not_allowed","message":"a delete may only set deleted_at"}';
        end if;
        execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
          into v_rev using p_owner, v_row, v_payload;
      end if;

    elsif v_op = 'update' then
      if cur_rev is null then return res || '{"status":"conflict","reason":"not_found"}'; end if;
      if cur_del then return res || '{"status":"conflict","reason":"deleted"}'; end if;
      if cur_rev is distinct from v_base then return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', 'stale'); end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'; end if;
      for k in select pg_catalog.jsonb_object_keys(v_payload) loop
        if (v_payload -> k) is distinct from (cur_data -> k) and not (k = any (rule.update_fields || array['updated_at', 'revision'])) then
          return res || pg_catalog.jsonb_build_object('status', 'rejected', 'reason', 'not_allowed', 'message', k || ' cannot be changed by an update');
        end if;
      end loop;
      -- Merge: fields this client doesn't send (for example newer ones) are kept (A33).
      v_new := cur_data || (select pg_catalog.jsonb_object_agg(x.key, x.value) from pg_catalog.jsonb_each(v_payload) x
                            where x.key = any (rule.update_fields || array['updated_at', 'revision']));
      execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
        into v_rev using p_owner, v_row, v_new;

    else -- undelete or replace
      if cur_rev is null then return res || '{"status":"conflict","reason":"not_found"}'; end if;
      if v_op = 'undelete' and not cur_del then return res || '{"status":"conflict","reason":"not_deleted"}'; end if;
      if v_op = 'replace' and cur_del then return res || '{"status":"conflict","reason":"deleted"}'; end if;
      if v_op = 'undelete' and not rule.remove_allowed then return res || '{"status":"rejected","reason":"not_allowed","message":"records of this kind are never deleted"}'; end if;
      if cur_rev is distinct from v_base then return res || pg_catalog.jsonb_build_object('status', 'conflict', 'reason', 'stale'); end if;
      if v_payload ->> 'deleted_at' is not null then return res || '{"status":"rejected","reason":"invalid","message":"use a delete operation for tombstones"}'; end if;
      if (cur_data ->> 'schema_version')::int > v_max_schema then
        return res || '{"status":"rejected","reason":"update_required","message":"the stored record is newer than this client understands"}';
      end if;
      execute pg_catalog.format('update public.%I x set data = $3 where x.owner_id = $1 and x.id = $2 returning revision', v_table)
        into v_rev using p_owner, v_row, v_payload;
    end if;
  exception
    when unique_violation then
      return res || '{"status":"conflict","reason":"duplicate_key"}';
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

-- Idempotent wrapper: claim the op id (with the server-computed payload hash), apply, store the result, all in
-- the caller's transaction (A26). A concurrent duplicate waits on the primary key, then returns the stored result.
create function private.apply_one(p_owner uuid, p_device uuid, e jsonb) returns jsonb
language plpgsql set search_path = '' as $$
declare v_op_id uuid; v_hash text; v_prev private.processed_ops; v_res jsonb; v_cur jsonb;
begin
  if pg_catalog.jsonb_typeof(e) <> 'object' or coalesce(e ->> 'op_id', '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'sv:invalid_request: every operation needs a valid op_id' using errcode = 'P0001';
  end if;
  v_op_id := (e ->> 'op_id')::uuid;
  v_hash := private.sha256_hex(private.canonical_json(pg_catalog.jsonb_build_object(
    'table', e -> 'table', 'row_id', e -> 'row_id', 'op', e -> 'op',
    'base_revision', coalesce(e -> 'base_revision', 'null'::jsonb), 'payload', coalesce(e -> 'payload', 'null'::jsonb))));

  insert into private.processed_ops (owner_id, op_id, payload_hash, device_id) values (p_owner, v_op_id, v_hash, p_device)
  on conflict (owner_id, op_id) do nothing;
  if not found then
    select * into v_prev from private.processed_ops x where x.owner_id = p_owner and x.op_id = v_op_id;
    if v_prev.payload_hash <> v_hash then
      return pg_catalog.jsonb_build_object('op_id', v_op_id, 'status', 'rejected', 'reason', 'op_id_reused',
                                           'message', 'this operation id was already used for a different change');
    end if;
    v_res := v_prev.result || '{"replayed":true}';
  else
    v_res := private.apply_op(p_owner, e, v_hash);
    update private.processed_ops x set result = v_res where x.owner_id = p_owner and x.op_id = v_op_id;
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
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; p private.protocol; v_state text;
begin
  select * into ai from private.account_init x where x.owner_id = v_uid;
  v_state := coalesce(ai.state, case when private.has_rows(v_uid) then 'initialized' else 'empty' end);
  select * into p from private.protocol;
  return pg_catalog.jsonb_build_object('state', v_state, 'initializing_device', ai.device_id, 'started_at', ai.started_at,
    'protocol', pg_catalog.jsonb_build_object('min_supported', p.min_supported, 'current', p.current_version, 'schema_versions', p.supported_schema_versions));
end $$;

-- A32: exactly one device may initialize an empty account; others are told to wait or download.
create function public.sv_begin_initial_upload(p_protocol int, p_device_id uuid, p_take_over boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init;
begin
  perform private.require_device(v_uid, p_device_id);
  insert into private.account_init (owner_id, state) values (v_uid, 'empty') on conflict (owner_id) do nothing;
  select * into ai from private.account_init x where x.owner_id = v_uid for update;
  if ai.state = 'empty' and private.has_rows(v_uid) then
    update private.account_init x set state = 'initialized', completed_at = pg_catalog.now() where x.owner_id = v_uid;
    return '{"status":"has_data"}';
  elsif ai.state = 'initialized' then
    return '{"status":"has_data"}';
  elsif ai.state = 'initializing' and ai.device_id <> p_device_id and not coalesce(p_take_over, false) then
    return pg_catalog.jsonb_build_object('status', 'in_progress_elsewhere', 'device_id', ai.device_id, 'started_at', ai.started_at);
  end if;
  update private.account_init x set state = 'initializing', device_id = p_device_id, started_at = pg_catalog.now() where x.owner_id = v_uid;
  return pg_catalog.jsonb_build_object('status', 'claimed', 'taken_over', ai.state = 'initializing' and ai.device_id <> p_device_id);
end $$;

create function public.sv_complete_initial_upload(p_protocol int, p_device_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init;
begin
  perform private.require_device(v_uid, p_device_id);
  select * into ai from private.account_init x where x.owner_id = v_uid for update;
  if found and ai.state = 'initialized' then return '{"status":"initialized"}'; end if;
  if not found or ai.state <> 'initializing' or ai.device_id <> p_device_id then
    raise exception 'sv:not_initializing: this device is not initializing the account' using errcode = 'P0001';
  end if;
  update private.account_init x set state = 'initialized', device_id = null, completed_at = pg_catalog.now() where x.owner_id = v_uid;
  return '{"status":"initialized"}';
end $$;

create function public.sv_apply_changes(p_protocol int, p_device_id uuid, p_ops jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := private.require_caller(p_protocol); ai private.account_init; op jsonb; v_results jsonb := '[]';
begin
  perform private.require_device(v_uid, p_device_id);
  if pg_catalog.jsonb_typeof(p_ops) is distinct from 'array' or pg_catalog.jsonb_array_length(p_ops) not between 1 and 500 then
    raise exception 'sv:invalid_request: send between 1 and 500 operations' using errcode = 'P0001';
  end if;
  if pg_catalog.octet_length(p_ops::text) > 2097152 then
    raise exception 'sv:payload_too_large: at most 2 MB per request' using errcode = 'P0001';
  end if;
  -- Writes are allowed once the account is initialized, or by the device that is initializing it (A32).
  select * into ai from private.account_init x where x.owner_id = v_uid for share;
  if not found or not (ai.state = 'initialized' or (ai.state = 'initializing' and ai.device_id = p_device_id)) then
    raise exception 'sv:not_initialized: begin the initial upload (or download) first' using errcode = 'P0001';
  end if;
  for op in select * from pg_catalog.jsonb_array_elements(p_ops) loop
    v_results := v_results || pg_catalog.jsonb_build_array(private.apply_one(v_uid, p_device_id, op));
  end loop;
  -- Bookkeeping only: never wait for another transaction of the same device (that would serialize its pushes).
  update private.devices x set last_seen = pg_catalog.now()
  where (x.owner_id, x.id) in (select y.owner_id, y.id from private.devices y where y.owner_id = v_uid and y.id = p_device_id for update skip locked);
  return pg_catalog.jsonb_build_object('protocol', p_protocol, 'results', v_results);
end $$;

-- A25: transaction-watermark state feed. The first page fixes W = oldest running transaction id; every
-- transaction below W has finished. Rows with since <= txid < W are returned in (txid, table, id) order.
-- Later pages and the final acknowledgement carry W and the position in server-signed tokens.
create function public.sv_pull_changes(p_protocol int, p_device_id uuid, p_since text default null, p_page_token text default null, p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_caller(p_protocol); d private.devices; tok jsonb;
  v_since xid8; v_w xid8; a_txid xid8; a_table text; a_id uuid; v_sql text; v_rows jsonb; v_n int; v_last jsonb;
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
    a_txid := (tok ->> 'at')::xid8; a_table := tok ->> 'an'; a_id := (tok ->> 'ai')::uuid;
  end if;

  select pg_catalog.string_agg(pg_catalog.format(
    '(select %L::text collate "C" as t, x.id, x.txid, x.revision, x.deleted, x.data from public.%I x '
    'where x.owner_id = $1 and x.txid >= $2 and x.txid < $3 '
    'and ($4::xid8 is null or (x.txid, %L::text collate "C", x.id) > ($4::xid8, $5::text collate "C", $6::uuid)) '
    'order by x.txid, x.id limit $7)', e.name, e.name, e.name), ' union all ' order by e.ord)
    into v_sql from private.entity_tables e;
  execute 'select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''table'', u.t, ''id'', u.id, ''txid'', u.txid::text, '
          '''revision'', u.revision, ''deleted'', u.deleted, ''data'', u.data) order by u.txid, u.t, u.id), ''[]'') '
          'from (select * from (' || v_sql || ') w order by w.txid, w.t, w.id limit $7) u'
    into v_rows using v_uid, v_since, v_w, a_txid, a_table, a_id, p_limit + 1;

  v_n := pg_catalog.jsonb_array_length(v_rows);
  if v_n > p_limit then
    v_rows := v_rows - p_limit; -- drop the look-ahead row
    v_last := v_rows -> (p_limit - 1);
    return pg_catalog.jsonb_build_object('rows', v_rows, 'watermark', v_w::text, 'next_page_token',
      private.sign_token(pg_catalog.jsonb_build_object('k', 'page', 'o', v_uid, 'd', p_device_id, 's', v_since::text, 'w', v_w::text,
                                                      'at', v_last ->> 'txid', 'an', v_last ->> 'table', 'ai', v_last ->> 'id')));
  end if;
  return pg_catalog.jsonb_build_object('rows', v_rows, 'watermark', v_w::text, 'next_page_token', null,
    'ack_token', private.sign_token(pg_catalog.jsonb_build_object('k', 'ack', 'o', v_uid, 'd', p_device_id, 'w', v_w::text)));
end $$;

-- The client acknowledges only after applying every page; the device cursor then moves to that W (never back).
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

-- Full reconciliation (cursor lost or corrupt): every row's id, revision and tombstone flag, by id.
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
  execute pg_catalog.format('select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(''id'', u.id, ''revision'', u.revision, ''deleted'', u.deleted) order by u.id), ''[]'') '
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

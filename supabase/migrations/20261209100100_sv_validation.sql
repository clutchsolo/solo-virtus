-- SOLO Virtus M3a (AUTH-11, O3-8): server-side validation that mirrors the client's zod schemas.
--   1. Structure: JSON Schemas GENERATED from the client's zod schemas (next migration), checked with pg_jsonschema.
--   2. What JSON Schema can't express is written here and proven equal to the client by parity tests
--      (app/server-tests/parity.test.ts): UTF-16 string lengths (JavaScript counts UTF-16 code units), real
--      calendar dates and timestamps, trimmed names, program cross-references, canonical JSON, SHA-256 and UUID v5.
-- No training values are encoded here: only the structural rules the client already enforces.

-- ---------------------------------------------------------------------------------------------------------
-- Canonical JSON (must equal app/src/domain/canonical.ts canonicalJson for every value the client can produce)
-- ---------------------------------------------------------------------------------------------------------

-- A string's sort key in UTF-16 code-unit order (JavaScript's default string comparison).
create function private.utf16_sort_key(s text) returns bytea
language sql immutable strict parallel safe set search_path = '' as $$
  select coalesce(pg_catalog.string_agg(
    case when cp < 65536 then pg_catalog.decode(pg_catalog.lpad(pg_catalog.to_hex(cp), 4, '0'), 'hex')
         else pg_catalog.decode(pg_catalog.lpad(pg_catalog.to_hex(55296 + ((cp - 65536) >> 10)), 4, '0')
                                || pg_catalog.lpad(pg_catalog.to_hex(56320 + ((cp - 65536) & 1023)), 4, '0'), 'hex') end,
    ''::bytea order by n), ''::bytea)
  from (select pg_catalog.ascii(ch) as cp, n from pg_catalog.regexp_split_to_table(s, '') with ordinality as c(ch, n)) x
$$;

-- JavaScript's JSON number form for a finite value (JSON.stringify): plain decimal for 1e-6 <= |x| < 1e21,
-- otherwise exponential with the shortest digits (the JSON text the client sent already carries them).
create function private.js_number(n numeric) returns text
language plpgsql immutable strict parallel safe set search_path = '' as $$
declare a numeric := pg_catalog.abs(n); s text; digits text; lead int; e int; sign text := case when n < 0 then '-' else '' end;
begin
  n := pg_catalog.trim_scale(n);
  if n = 0 then return '0'; end if;
  a := pg_catalog.trim_scale(a);
  if a >= 0.000001 and a < 1e21 then
    return sign || a::text;
  end if;
  if a < 0.000001 then
    s := pg_catalog.substr(a::text, 3);                 -- digits after "0."
    lead := pg_catalog.length(s) - pg_catalog.length(pg_catalog.ltrim(s, '0'));
    digits := pg_catalog.ltrim(s, '0');
    e := -(lead + 1);
  else
    s := pg_catalog.trunc(a)::text;                     -- >= 1e21 has no fractional digits in JS output
    digits := pg_catalog.rtrim(s, '0');
    e := pg_catalog.length(s) - 1;
  end if;
  return sign || pg_catalog.substr(digits, 1, 1)
         || case when pg_catalog.length(digits) > 1 then '.' || pg_catalog.substr(digits, 2) else '' end
         || 'e' || case when e > 0 then '+' else '-' end || pg_catalog.abs(e)::text;
end $$;

create function private.canonical_json(j jsonb) returns text
language plpgsql immutable strict parallel safe set search_path = '' as $$
declare t text := pg_catalog.jsonb_typeof(j); r text; astral boolean;
begin
  if t = 'object' then
    select bool_or(k ~ '[\U00010000-\U0010FFFF]') into astral from pg_catalog.jsonb_object_keys(j) as o(k);
    if coalesce(astral, false) then
      select '{' || coalesce(pg_catalog.string_agg(pg_catalog.to_jsonb(k)::text || ':' || private.canonical_json(v), ',' order by private.utf16_sort_key(k)), '') || '}'
        into r from pg_catalog.jsonb_each(j) as e(k, v);
    else
      select '{' || coalesce(pg_catalog.string_agg(pg_catalog.to_jsonb(k)::text || ':' || private.canonical_json(v), ',' order by k collate "C"), '') || '}'
        into r from pg_catalog.jsonb_each(j) as e(k, v);
    end if;
    return r;
  elsif t = 'array' then
    select '[' || coalesce(pg_catalog.string_agg(private.canonical_json(v), ',' order by n), '') || ']'
      into r from pg_catalog.jsonb_array_elements(j) with ordinality as a(v, n);
    return r;
  elsif t = 'number' then
    return private.js_number((j #>> '{}')::numeric);
  end if;
  return j::text; -- string (same escaping as JSON.stringify), boolean, null
end $$;

create function private.sha256_hex(t text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(t, 'UTF8')), 'hex')
$$;

-- app/src/data/ids.ts: UUID v5 in the fixed project namespace.
create function private.stable_id(natural_key text) returns uuid
language sql immutable strict parallel safe set search_path = '' as $$
  select extensions.uuid_generate_v5('d7ea0e17-45a4-4c2c-b324-8fee1266d8ae'::uuid, natural_key)
$$;

-- ---------------------------------------------------------------------------------------------------------
-- Dates, timestamps and text (app/src/domain/dates.ts isLocalDate; backupSchemas.ts timestamp)
-- ---------------------------------------------------------------------------------------------------------

create function private.is_local_date(s text) returns boolean
language plpgsql immutable parallel safe set search_path = '' as $$
declare y int; m int; d int;
begin
  if s is null or s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false; end if;
  y := pg_catalog.substr(s, 1, 4)::int; m := pg_catalog.substr(s, 6, 2)::int; d := pg_catalog.substr(s, 9, 2)::int;
  if y < 1 or m < 1 or m > 12 or d < 1 then return false; end if;
  return d <= pg_catalog.date_part('day', pg_catalog.make_date(y, m, 1) + interval '1 month - 1 day')::int;
end $$;

-- A UTC timestamp the client accepts: the shape, a real calendar date, and a time JavaScript's Date.parse accepts
-- (24:00:00 only with a zero fraction).
create function private.is_timestamp(s text) returns boolean
language plpgsql immutable parallel safe set search_path = '' as $$
declare m text[]; hh int; mi int; ss int;
begin
  m := pg_catalog.regexp_match(s, '^([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})(\.([0-9]{1,3}))?Z$');
  if m is null or not private.is_local_date(m[1]) then return false; end if;
  hh := m[2]::int; mi := m[3]::int; ss := m[4]::int;
  if hh = 24 then return mi = 0 and ss = 0 and coalesce(m[6], '0') ~ '^0+$'; end if;
  return hh < 24 and mi < 60 and ss < 60;
end $$;

-- JavaScript string length (UTF-16 code units). JSON Schema maxLength counts code points.
create function private.utf16_length(s text) returns int
language sql immutable strict parallel safe set search_path = '' as $$
  select pg_catalog.length(s) + (select count(*)::int from pg_catalog.regexp_matches(s, '[\U00010000-\U0010FFFF]', 'g'))
$$;

-- JavaScript String.prototype.trim whitespace.
create function private.is_trimmed(s text) returns boolean
language sql immutable strict parallel safe set search_path = '' as $$
  select s !~ '^[\t\n\v\f\r    -     　﻿]'
     and s !~ '[\t\n\v\f\r    -     　﻿]$'
$$;

-- Does a (generated, already structurally validated) schema branch describe this instance?
create function private.schema_branch_matches(b jsonb, inst jsonb) returns boolean
language plpgsql immutable parallel safe set search_path = '' as $$
declare t text := pg_catalog.jsonb_typeof(inst); bt text := b ->> 'type'; k text; v jsonb;
begin
  if bt is not null and not (bt = t or (bt = 'integer' and t = 'number')) then return false; end if;
  if b ? 'const' and (b -> 'const') is distinct from inst then return false; end if;
  if t = 'object' and b ? 'properties' then
    for k, v in select * from pg_catalog.jsonb_each(inst) loop
      if not (b -> 'properties') ? k and (b -> 'additionalProperties') = 'false'::jsonb then return false; end if;
      if (b -> 'properties' -> k) ? 'const' and (b -> 'properties' -> k -> 'const') is distinct from v then return false; end if;
    end loop;
  end if;
  return true;
end $$;

-- Checks every string against its schema's maxLength in UTF-16 code units (JavaScript semantics).
create function private.utf16_lengths_ok(sch jsonb, inst jsonb) returns boolean
language plpgsql immutable parallel safe set search_path = '' as $$
declare t text := pg_catalog.jsonb_typeof(inst); b jsonb; k text; v jsonb; sub jsonb;
begin
  if sch is null then return true; end if;
  if sch ? 'anyOf' or sch ? 'oneOf' then
    for b in select * from pg_catalog.jsonb_array_elements(coalesce(sch -> 'anyOf', sch -> 'oneOf')) loop
      if private.schema_branch_matches(b, inst) and private.utf16_lengths_ok(b, inst) then return true; end if;
    end loop;
    return false;
  end if;
  if t = 'string' then
    return not (sch ? 'maxLength') or private.utf16_length(inst #>> '{}') <= (sch ->> 'maxLength')::int;
  elsif t = 'object' then
    for k, v in select * from pg_catalog.jsonb_each(inst) loop
      sub := coalesce(sch -> 'properties' -> k, case when pg_catalog.jsonb_typeof(sch -> 'additionalProperties') = 'object' then sch -> 'additionalProperties' end);
      if not private.utf16_lengths_ok(sub, v) then return false; end if;
    end loop;
  elsif t = 'array' then
    for v in select * from pg_catalog.jsonb_array_elements(inst) loop
      if not private.utf16_lengths_ok(sch -> 'items', v) then return false; end if;
    end loop;
  end if;
  return true;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Program content (app/src/domain/program/schema.ts superRefine), after the generated structural schema
-- ---------------------------------------------------------------------------------------------------------

create function private.keys_of(arr jsonb) returns text[]
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(array_agg(e ->> 'key'), '{}') from pg_catalog.jsonb_array_elements(coalesce(arr, '[]')) e
$$;

create function private.has_duplicate_keys(arr jsonb) returns boolean
language sql immutable parallel safe set search_path = '' as $$
  select count(*) <> count(distinct e ->> 'key') from pg_catalog.jsonb_array_elements(coalesce(arr, '[]')) e
$$;

-- Returns the first issue, or null when the content satisfies every cross-field rule.
create function private.program_issue(c jsonb) returns text
language plpgsql immutable parallel safe set search_path = '' as $$
declare
  allowed constant jsonb := '{"primary":["rir","pending"],"secondary":["rir","pending"],"accessory":["rir","pending"],"power":["quality","pending"],"skill":["quality","pending"],"core":["controlled","pending"],"carry":["posture_grip","pending"],"mobility":["range","pending"]}';
  equipment text[]; profiles text[]; exercises text[]; phases text[]; sessions text[]; models text[]; pathways text[]; routines text[];
  arr text; x jsonb; v jsonb; k text; prev jsonb; ex jsonb; tpl jsonb; ph jsonb; tgt jsonb; tp jsonb; base jsonb;
  effort_for text[] := '{}'; slots text[] := '{}'; subs text[] := '{}'; p text; lo numeric; hi numeric;
begin
  foreach arr in array array['equipment','equipment_profiles','exercises','phases','session_templates','prescriptions',
                             'progression_models','skill_pathways','mobility_routines','conditioning'] loop
    if private.has_duplicate_keys(c -> arr) then return 'duplicate key in ' || arr; end if;
  end loop;
  equipment := private.keys_of(c -> 'equipment'); profiles := private.keys_of(c -> 'equipment_profiles');
  exercises := private.keys_of(c -> 'exercises'); phases := private.keys_of(c -> 'phases');
  sessions := private.keys_of(c -> 'session_templates'); models := private.keys_of(c -> 'progression_models');
  pathways := private.keys_of(c -> 'skill_pathways'); routines := private.keys_of(c -> 'mobility_routines');

  -- Every {min, max} range object (zod `range` refine).
  if exists (select 1 from pg_catalog.jsonb_path_query(c, 'strict $.**') o
             where pg_catalog.jsonb_typeof(o) = 'object' and o ? 'min' and o ? 'max'
               and (select count(*) from pg_catalog.jsonb_object_keys(o)) = 2
               and (o ->> 'min')::numeric > (o ->> 'max')::numeric) then
    return 'a range minimum exceeds its maximum';
  end if;
  -- Trimmed names and phase labels (zod `.trim()`).
  if exists (select 1 from pg_catalog.jsonb_path_query(c, 'strict $.**.name') n where pg_catalog.jsonb_typeof(n) = 'string' and not private.is_trimmed(n #>> '{}'))
     or exists (select 1 from pg_catalog.jsonb_array_elements(c -> 'phases') e where not private.is_trimmed(e ->> 'label')) then
    return 'a name has leading or trailing whitespace';
  end if;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'equipment_profiles') loop
    if exists (select 1 from pg_catalog.jsonb_array_elements(x -> 'available') a where not ((a ->> 'equipment') = any (equipment)))
       or exists (select 1 from pg_catalog.jsonb_array_elements_text(x -> 'unconfirmed') u where not (u = any (equipment))) then
      return 'unknown equipment in a profile';
    end if;
    if exists (select 1 from pg_catalog.jsonb_array_elements_text(x -> 'unconfirmed') u
               where u in (select a ->> 'equipment' from pg_catalog.jsonb_array_elements(x -> 'available') a)) then
      return 'equipment both available and unconfirmed';
    end if;
  end loop;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'exercises') loop
    if exists (select 1 from pg_catalog.jsonb_array_elements(x -> 'requires') g, pg_catalog.jsonb_array_elements_text(g) q where not (q = any (equipment))) then
      return 'unknown equipment in an exercise';
    end if;
    if x ? 'progression' and not ((x ->> 'progression') = any (models)) then return 'unknown progression model'; end if;
    if exists (select 1 from pg_catalog.jsonb_array_elements_text(x -> 'related') r where not (r = any (exercises))) then return 'unknown related exercise'; end if;
  end loop;

  -- Phases: profile known, valid range, only the last may be open, no overlaps, no gaps.
  prev := null;
  for x in select e from pg_catalog.jsonb_array_elements(c -> 'phases') e order by e ->> 'start' collate "C" loop
    if not private.is_local_date(x ->> 'start') or (x ->> 'end' is not null and not private.is_local_date(x ->> 'end')) then
      return 'a phase date is not a real calendar date';
    end if;
    if not ((x ->> 'profile') = any (profiles)) then return 'unknown equipment profile in a phase'; end if;
    if x ->> 'end' is not null and (x ->> 'end') collate "C" < (x ->> 'start') then return 'a phase ends before it starts'; end if;
    if prev is not null then
      if prev ->> 'end' is null then return 'only the last phase may be open-ended'; end if;
      if (x ->> 'start') collate "C" <= (prev ->> 'end') then return 'phases overlap'; end if;
      if (x ->> 'start') <> pg_catalog.to_char((prev ->> 'end')::date + 1, 'YYYY-MM-DD') then return 'gap between phases'; end if;
    end if;
    prev := x;
  end loop;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'role_effort') loop
    if exists (select 1 from pg_catalog.jsonb_array_elements_text(x -> 'phases') q where not (q = any (phases))) then return 'unknown phase in role effort'; end if;
    for k, v in select * from pg_catalog.jsonb_each(x -> 'effort') loop
      if not ((allowed -> k) ? (v ->> 'kind')) then return 'effort kind not allowed for the role'; end if;
      if v ->> 'kind' = 'rir' and (v ->> 'min')::int > (v ->> 'max')::int then return 'RIR min exceeds max'; end if;
      for p in select * from pg_catalog.jsonb_array_elements_text(x -> 'phases') loop
        if (p || '|' || k) = any (effort_for) then return 'effort defined twice'; end if;
        effort_for := effort_for || (p || '|' || k);
      end loop;
    end loop;
  end loop;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'session_templates') loop
    if not ((x ->> 'profile') = any (profiles)) then return 'unknown equipment profile in a session template'; end if;
    if (x ->> 'profile') || '|' || (x ->> 'weekday') || '|' || (x ->> 'kind') = any (slots) then return 'two templates in one slot'; end if;
    slots := slots || ((x ->> 'profile') || '|' || (x ->> 'weekday') || '|' || (x ->> 'kind'));
  end loop;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'prescriptions') loop
    if not ((x ->> 'session') = any (sessions)) then return 'unknown session template in a prescription'; end if;
    if not ((x ->> 'exercise') = any (exercises)) then return 'unknown exercise in a prescription'; end if;
    select e into ex from pg_catalog.jsonb_array_elements(c -> 'exercises') e where e ->> 'key' = x ->> 'exercise' limit 1;
    select e into tpl from pg_catalog.jsonb_array_elements(c -> 'session_templates') e where e ->> 'key' = x ->> 'session' limit 1;
    tgt := x -> 'target';
    if tgt ->> 'kind' <> 'pending' then
      lo := coalesce(tgt ->> 'min', tgt ->> 'min_s', tgt ->> 'min_m')::numeric;
      hi := coalesce(tgt ->> 'max', tgt ->> 'max_s', tgt ->> 'max_m')::numeric;
      if lo > hi then return 'target min exceeds max'; end if;
      if tgt ->> 'per' = 'direction' then return '"per direction" is only for mobility steps'; end if;
      if ex ->> 'laterality' = 'unilateral' and tgt ->> 'per' <> 'side' then return 'unilateral target must be per side'; end if;
      if ex ->> 'laterality' = 'bilateral' and tgt ->> 'per' = 'side' then return 'bilateral target per side'; end if;
    end if;
    if pg_catalog.jsonb_typeof(x -> 'rest_s') = 'object' and (x -> 'rest_s' ->> 'min')::numeric > (x -> 'rest_s' ->> 'max')::numeric then return 'rest min exceeds max'; end if;
    if x ? 'effort_override' and not ((allowed -> (x ->> 'role')) ? (x -> 'effort_override' ->> 'kind')) then return 'effort override not allowed for the role'; end if;
    if not exists (select 1 from pg_catalog.jsonb_object_keys(x -> 'by_phase')) then return 'a prescription needs at least one phase'; end if;
    for k, v in select * from pg_catalog.jsonb_each(x -> 'by_phase') loop
      select e into ph from pg_catalog.jsonb_array_elements(c -> 'phases') e where e ->> 'key' = k limit 1;
      if ph is null then return 'unknown phase in a prescription'; end if;
      if tpl is not null and (ph ->> 'profile') <> (tpl ->> 'profile') then return 'phase profile differs from the session profile'; end if;
      if not x ? 'effort_override' and not ((k || '|' || (x ->> 'role')) = any (effort_for)) then return 'no effort defined for the role in the phase'; end if;
      if v ? 'sets_range' and not x ? 'replaces' then return 'a set range is only allowed for replacement work'; end if;
    end loop;
    if x ? 'replaces' then
      if not (x ->> 'optional')::boolean then return 'replacement work must be optional'; end if;
      select e into tp from pg_catalog.jsonb_array_elements(c -> 'prescriptions') e where e ->> 'key' = x -> 'replaces' ->> 'prescription' limit 1;
      if tp is null then return 'unknown replaced prescription'; end if;
      if (tp ->> 'session') <> (x ->> 'session') then return 'replaced prescription in another session'; end if;
      if tp ? 'replaces' then return 'cannot replace replacement work'; end if;
      for k, v in select * from pg_catalog.jsonb_each(x -> 'by_phase') loop
        base := tp -> 'by_phase' -> k;
        if coalesce((v ->> 'sets')::int, (v -> 'sets_range' ->> 'min')::int)
           > coalesce(case when base ? 'sets' then (base ->> 'sets')::int end, 0) then
          return 'replaces more sets than the replaced prescription has';
        end if;
      end loop;
    end if;
    if x ? 'skill' then
      if not ((x -> 'skill' ->> 'pathway') = any (pathways)) then return 'unknown skill pathway'; end if;
      if x -> 'skill' ? 'stage' and not exists (
           select 1 from pg_catalog.jsonb_array_elements(c -> 'skill_pathways') pw, pg_catalog.jsonb_array_elements(pw -> 'stages') st
           where pw ->> 'key' = x -> 'skill' ->> 'pathway' and st ->> 'key' = x -> 'skill' ->> 'stage') then
        return 'unknown skill stage';
      end if;
    end if;
  end loop;

  for x in select * from pg_catalog.jsonb_array_elements(c -> 'substitutions') loop
    if not ((x ->> 'from') = any (exercises)) or not ((x ->> 'to') = any (exercises)) then return 'unknown exercise in a substitution'; end if;
    if x ->> 'from' = x ->> 'to' then return 'an exercise cannot substitute for itself'; end if;
    if (x ->> 'from') || '>' || (x ->> 'to') = any (subs) then return 'duplicate substitution'; end if;
    subs := subs || ((x ->> 'from') || '>' || (x ->> 'to'));
  end loop;
  for x in select * from pg_catalog.jsonb_array_elements(c -> 'skill_pathways') loop
    if private.has_duplicate_keys(x -> 'stages') then return 'duplicate stage key'; end if;
    if exists (select 1 from pg_catalog.jsonb_array_elements_text(x -> 'assessment_candidates') q
               where not (q = any (private.keys_of(x -> 'stages')))) then return 'unknown assessment stage'; end if;
  end loop;
  for x in select * from pg_catalog.jsonb_array_elements(c -> 'mobility_routines') loop
    if x ? 'variant_of' and not ((x ->> 'variant_of') = any (routines)) then return 'unknown routine in variant_of'; end if;
    if pg_catalog.jsonb_array_length(x -> 'steps') = 0 and coalesce(x ->> 'pending_note', '') = '' then return 'a routine without steps must explain what is pending'; end if;
    if private.has_duplicate_keys(x -> 'steps') then return 'duplicate step key'; end if;
  end loop;
  for x in select * from pg_catalog.jsonb_array_elements(c -> 'mobility_schedule') loop
    if not ((x ->> 'routine') = any (routines)) then return 'unknown routine in the schedule'; end if;
  end loop;
  for x in select * from pg_catalog.jsonb_array_elements(c -> 'conditioning') loop
    if private.has_duplicate_keys(x -> 'options') then return 'duplicate conditioning option'; end if;
    if exists (select 1 from pg_catalog.jsonb_array_elements(x -> 'eligibility') el, pg_catalog.jsonb_array_elements_text(el -> 'phases') q where not (q = any (phases))) then
      return 'unknown phase in conditioning';
    end if;
    if exists (select 1 from pg_catalog.jsonb_array_elements(x -> 'eligibility') el, pg_catalog.jsonb_array_elements_text(el -> 'options') q
               where not (q = any (private.keys_of(x -> 'options')))) then
      return 'unknown option in conditioning';
    end if;
  end loop;
  return null;
end $$;

-- ---------------------------------------------------------------------------------------------------------
-- Row validation (app/src/data/backupSchemas.ts ROW_SCHEMAS + checkRowSemantics). Returns an issue or null.
-- ---------------------------------------------------------------------------------------------------------
create function private.validate_row(p_owner uuid, p_table text, r jsonb) returns text
language plpgsql stable set search_path = '' as $$
declare sch jsonb; psch jsonb; f text; sha text; pkey text;
begin
  if pg_catalog.jsonb_typeof(r) <> 'object' then return 'the record must be an object'; end if;
  if coalesce(r ->> 'schema_version', '') !~ '^[0-9]{1,6}$' then return 'unsupported record schema version'; end if;
  select s.schema into sch from private.row_schemas s where s.table_name = p_table and s.schema_version = (r ->> 'schema_version')::int;
  if sch is null then return 'unsupported record schema version'; end if;
  if not extensions.jsonb_matches_schema(sch::json, r) then return 'the record does not match its schema'; end if;
  if not private.utf16_lengths_ok(sch, r) then return 'a text value is too long'; end if;
  foreach f in array array['created_at', 'updated_at', 'deleted_at', 'recorded_at'] loop
    if r ->> f is not null and not private.is_timestamp(r ->> f) then return f || ' is not a real UTC timestamp'; end if;
  end loop;
  foreach f in array array['local_date', 'effective_from'] loop
    if r ->> f is not null and not private.is_local_date(r ->> f) then return f || ' is not a real calendar date'; end if;
  end loop;
  if pg_catalog.jsonb_typeof(r -> 'prescription_snapshot') = 'object' and not private.is_timestamp(r -> 'prescription_snapshot' ->> 'created_at') then
    return 'prescription_snapshot.created_at is not a real UTC timestamp';
  end if;

  if p_table = 'programs' and (r ->> 'id')::uuid <> private.stable_id('program:' || (r ->> 'key')) then
    return 'id does not match the program key';
  elsif p_table = 'exercises' then
    select p.data ->> 'key' into pkey from public.programs p where p.owner_id = p_owner and p.id = (r ->> 'program_id')::uuid;
    if pkey is not null and (r ->> 'id')::uuid <> private.stable_id('exercise:' || pkey || ':' || (r ->> 'key')) then
      return 'id does not match the program and exercise key';
    end if;
  elsif p_table = 'program_versions' then
    select s.schema into psch from private.program_schemas s where s.format_version = 1;
    if not extensions.jsonb_matches_schema(psch::json, r -> 'content') or not private.utf16_lengths_ok(psch, r -> 'content') then
      return 'program content is not valid';
    end if;
    if private.program_issue(r -> 'content') is not null then
      return 'program content is not valid (' || private.program_issue(r -> 'content') || ')';
    end if;
    sha := private.sha256_hex(private.canonical_json(r -> 'content'));
    if sha <> r ->> 'content_sha256'
       or (r ->> 'id')::uuid <> private.stable_id('program-version:' || (r ->> 'program_key') || ':' || sha)
       or (r ->> 'program_id')::uuid <> private.stable_id('program:' || (r ->> 'program_key')) then
      return 'does not match its content';
    end if;
  elsif p_table = 'sessions' and pg_catalog.jsonb_typeof(r -> 'prescription_snapshot') = 'object'
        and (r -> 'prescription_snapshot' ->> 'program_version_id') is distinct from (r ->> 'program_version_id') then
    return 'prescription snapshot belongs to another program version';
  end if;
  return null;
end $$;

revoke all on all functions in schema private from public, anon, authenticated;

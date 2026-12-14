-- SOLO Virtus schema fingerprint (A38, M3B_PLAN §1.3 step 5). READ-ONLY: it changes nothing.
-- Run it on the hosted development project (SQL Editor) and compare with the CI database job's output
-- (test-results/schema-fingerprint.json). Every section must match; any difference is reviewed item by item.
-- Covers schemas public, private and sv_auth: relations and RLS flags, columns, constraints, indexes, triggers,
-- functions (full definitions, owners, privileges), policies, default privileges, fixed configuration rows,
-- and extensions. Function definitions are compared with line endings normalized (CRLF -> LF): text pasted into
-- the hosted SQL Editor may arrive with Windows line endings. It never reads account data, the allowlist, devices or the server secret.
with
roles(oid, name) as (select 0::oid, 'PUBLIC' union all select oid, rolname::text from pg_roles),
sch as (select oid, nspname::text as nspname, nspowner, nspacl from pg_namespace where nspname in ('public', 'private', 'sv_auth')),
rel as (
  select c.oid, s.nspname || '.' || c.relname as name, c.relkind, c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity, c.reloptions
  from pg_class c join sch s on s.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
),
items(section, item) as (
  select 'schemas', format('%s owner=%s acl=%s', s.nspname, pg_get_userbyid(s.nspowner),
    coalesce((select string_agg(format('%s>%s:%s%s', g.name, e.name, a.privilege_type, case when a.is_grantable then '*' else '' end), ',' order by e.name, a.privilege_type, g.name)
              from aclexplode(s.nspacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee), case when s.nspacl is null then 'default' else 'none' end))
  from sch s
  union all
  select 'relations', format('%s kind=%s owner=%s rls=%s force=%s opts=%s acl=%s', r.name, r.relkind, pg_get_userbyid(r.relowner), r.relrowsecurity, r.relforcerowsecurity, r.reloptions,
    coalesce((select string_agg(format('%s>%s:%s%s', g.name, e.name, a.privilege_type, case when a.is_grantable then '*' else '' end), ',' order by e.name, a.privilege_type, g.name)
              from aclexplode(r.relacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee), case when r.relacl is null then 'default' else 'none' end))
  from rel r
  union all
  select 'columns', format('%s.%s %s notnull=%s generated=%s identity=%s default=%s acl=%s', r.name, a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attgenerated, a.attidentity,
    pg_get_expr(d.adbin, d.adrelid), a.attacl)
  from rel r join pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  union all
  select 'constraints', format('%s %s %s', r.name, co.conname, pg_get_constraintdef(co.oid))
  from rel r join pg_constraint co on co.conrelid = r.oid
  union all
  select 'indexes', pg_get_indexdef(i.indexrelid)
  from rel r join pg_index i on i.indrelid = r.oid
  union all
  select 'triggers', format('%s enabled=%s', pg_get_triggerdef(t.oid), t.tgenabled)
  from rel r join pg_trigger t on t.tgrelid = r.oid and not t.tgisinternal
  union all
  select 'functions', format('%s.%s(%s) owner=%s acl=%s def=%s', s.nspname, p.proname, pg_get_function_identity_arguments(p.oid), pg_get_userbyid(p.proowner),
    coalesce((select string_agg(format('%s>%s:%s%s', g.name, e.name, a.privilege_type, case when a.is_grantable then '*' else '' end), ',' order by e.name, a.privilege_type, g.name)
              from aclexplode(p.proacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee), case when p.proacl is null then 'default' else 'none' end),
    replace(pg_get_functiondef(p.oid), chr(13), ''))
  from pg_proc p join sch s on s.oid = p.pronamespace where p.prokind in ('f', 'p')
  union all
  select 'policies', format('%s %s cmd=%s permissive=%s roles=%s using=%s check=%s', r.name, po.polname, po.polcmd, po.polpermissive,
    (select string_agg(x.name, ',' order by x.name) from roles x where x.oid = any (po.polroles)),
    pg_get_expr(po.polqual, po.polrelid), pg_get_expr(po.polwithcheck, po.polrelid))
  from rel r join pg_policy po on po.polrelid = r.oid
  union all
  select 'default_privileges', format('%s in %s %s: %s', pg_get_userbyid(d.defaclrole), coalesce(s.nspname, '(all)'), d.defaclobjtype,
    (select string_agg(format('%s>%s:%s', g.name, e.name, a.privilege_type), ',' order by e.name, a.privilege_type, g.name)
     from aclexplode(d.defaclacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee))
  from pg_default_acl d left join sch s on s.oid = d.defaclnamespace
  where pg_get_userbyid(d.defaclrole) = 'postgres' and (d.defaclnamespace = 0 or s.oid is not null)
  union all
  select 'configuration', 'protocol ' || (select string_agg(row_to_json(x)::text, ';') from private.protocol x)
  union all select 'configuration', 'protocol_versions ' || row_to_json(x)::text from private.protocol_versions x
  union all select 'configuration', 'entity_tables ' || row_to_json(x)::text from private.entity_tables x
  union all select 'configuration', 'entity_parents ' || row_to_json(x)::text from private.entity_parents x
  union all select 'configuration', format('row_schemas %s v%s %s', x.table_name, x.schema_version, md5(x.schema::text)) from private.row_schemas x
  union all select 'configuration', format('program_schemas v%s %s', x.format_version, md5(x.schema::text)) from private.program_schemas x
  union all
  select 'extensions', format('%s in %s version %s', e.extname, e.extnamespace::regnamespace, e.extversion)
  from pg_extension e where e.extname in ('pgcrypto', 'uuid-ossp', 'pg_jsonschema')
)
select section, count(*) as items, md5(string_agg(item, E'\n' order by item)) as hash
from items group by section
union all
select 'ALL (except extensions)', count(*), md5(string_agg(section || ': ' || item, E'\n' order by section, item))
from items where section <> 'extensions'
order by 1;

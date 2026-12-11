-- SOLO Virtus schema fingerprint DETAIL (A38). READ-ONLY: it changes nothing.
-- Item-level view of the sections that carry ownership and privileges (relations, functions, default privileges),
-- to review any difference between the hosted development project and the CI database item by item.
-- Function bodies are shown as an MD5 of pg_get_functiondef (identical text ⇒ identical hash); everything else is
-- shown in full. No account data is read.
with
roles(oid, name) as (select 0::oid, 'PUBLIC' union all select oid, rolname::text from pg_roles),
sch as (select oid, nspname::text as nspname from pg_namespace where nspname in ('public', 'private', 'sv_auth'))
select 'relations' as section, s.nspname || '.' || c.relname as key,
  format('kind=%s owner=%s rls=%s force=%s opts=%s acl=%s', c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity, c.reloptions,
    coalesce((select string_agg(format('%s>%s:%s%s', g.name, e.name, a.privilege_type, case when a.is_grantable then '*' else '' end), ',' order by e.name, a.privilege_type, g.name)
              from aclexplode(c.relacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee), case when c.relacl is null then 'default' else 'none' end)) as detail
from pg_class c join sch s on s.oid = c.relnamespace where c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
union all
select 'functions', s.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
  format('owner=%s acl=%s def_md5=%s', pg_get_userbyid(p.proowner),
    coalesce((select string_agg(format('%s>%s:%s%s', g.name, e.name, a.privilege_type, case when a.is_grantable then '*' else '' end), ',' order by e.name, a.privilege_type, g.name)
              from aclexplode(p.proacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee), case when p.proacl is null then 'default' else 'none' end),
    md5(replace(pg_get_functiondef(p.oid), chr(13), '')))
from pg_proc p join sch s on s.oid = p.pronamespace where p.prokind in ('f', 'p')
union all
select 'default_privileges', format('%s in %s %s', pg_get_userbyid(d.defaclrole), coalesce(s.nspname, '(all)'), d.defaclobjtype),
  (select string_agg(format('%s>%s:%s', g.name, e.name, a.privilege_type), ',' order by e.name, a.privilege_type, g.name)
   from aclexplode(d.defaclacl) a join roles g on g.oid = a.grantor join roles e on e.oid = a.grantee)
from pg_default_acl d left join sch s on s.oid = d.defaclnamespace
where pg_get_userbyid(d.defaclrole) = 'postgres' and (d.defaclnamespace = 0 or s.oid is not null)
order by 1, 2;

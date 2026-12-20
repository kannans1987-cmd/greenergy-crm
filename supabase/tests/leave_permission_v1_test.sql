-- Permission for everyone except the CEO and Super Admin (leave_permission_v1.sql).
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then return; end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
grant execute on all functions in schema pg_temp to authenticated, anon;
create or replace function pg_temp.d(n int) returns date language sql as $f$ select (now() at time zone 'Asia/Kolkata')::date + n $f$;
update business_settings set data = data || '{"week_off": [], "permissions_per_month": 0}' where key = 'leave';

-- one person per role: CEO, Super Admin, Sr Admin (task_manager), Sr / Jr / PM / BDM levels, intern, staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000b701', 'lp-ceo@gss.test', now(), '{"full_name":"LP CEO"}'),
 ('00000000-0000-0000-0000-00000000b702', 'lp-sa@gss.test',  now(), '{"full_name":"LP Super"}'),
 ('00000000-0000-0000-0000-00000000b703', 'lp-tm@gss.test',  now(), '{"full_name":"LP TM"}'),
 ('00000000-0000-0000-0000-00000000b704', 'lp-sr@gss.test',  now(), '{"full_name":"LP Sr"}'),
 ('00000000-0000-0000-0000-00000000b705', 'lp-jr@gss.test',  now(), '{"full_name":"LP Jr"}'),
 ('00000000-0000-0000-0000-00000000b706', 'lp-pm@gss.test',  now(), '{"full_name":"LP PM"}'),
 ('00000000-0000-0000-0000-00000000b707', 'lp-bdm@gss.test', now(), '{"full_name":"LP BDM"}'),
 ('00000000-0000-0000-0000-00000000b708', 'lp-in@gss.test',  now(), '{"full_name":"LP Intern"}'),
 ('00000000-0000-0000-0000-00000000b709', 'lp-st@gss.test',  now(), '{"full_name":"LP Staff"}');
update profiles set status = 'active', created_at = now() - interval '60 days' where email like 'lp-%@gss.test';
update profiles set role = 'admin' where email in ('lp-ceo@gss.test', 'lp-sa@gss.test');
update profiles set super_admin = true where email = 'lp-sa@gss.test';
update profiles set role = 'task_manager' where email = 'lp-tm@gss.test';
update profiles set allocation_level = 'senior'  where email = 'lp-sr@gss.test';
update profiles set allocation_level = 'junior'  where email = 'lp-jr@gss.test';
update profiles set allocation_level = 'project' where email = 'lp-pm@gss.test';
update profiles set allocation_level = 'bdm'     where email = 'lp-bdm@gss.test';
update profiles set intern = true where email = 'lp-in@gss.test';

create or replace function pg_temp.try(p_email text) returns text language plpgsql as $f$
declare u uuid := (select id from profiles where email = p_email);
begin
  perform set_config('request.jwt.claim.sub', u::text, true), set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason)
    values (u, 'permission', pg_temp.d(2), pg_temp.d(2), '11:00', '12:00', 'Bank work for home loan');
  reset role;
  return 'ok';
exception when others then reset role; return sqlerrm;
end $f$;

do $$ declare e text; r text; begin
  foreach e in array array['lp-tm', 'lp-sr', 'lp-jr', 'lp-pm', 'lp-bdm', 'lp-in', 'lp-st'] loop
    r := pg_temp.try(e || '@gss.test');
    if r <> 'ok' then raise exception 'FAILED: % could not apply for a permission: %', e, r; end if;
  end loop;
  foreach e in array array['lp-ceo', 'lp-sa'] loop
    r := pg_temp.try(e || '@gss.test');
    if r = 'ok' then raise exception 'FAILED (should have been refused): % applied for a permission', e; end if;
  end loop;
end $$;
select pg_temp.ok((select count(*) = 7 from leaves l join profiles p on p.id = l.employee_id
  where p.email like 'lp-%' and l.type = 'permission' and l.status = 'pending'), 'seven permissions waiting');

-- The CEO still records an absence for someone else
begin; set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000b701', true), set_config('request.jwt.claim.role', 'authenticated', true);
insert into leaves (employee_id, type, from_date, to_date, reason)
  values ('00000000-0000-0000-0000-00000000b709', 'absence', pg_temp.d(-3), pg_temp.d(-3), 'Did not come, no call');
commit;
select pg_temp.ok(exists (select 1 from leaves where employee_id = '00000000-0000-0000-0000-00000000b709' and type = 'absence'), 'CEO records an absence');

select 'ALL LEAVE PERMISSION CHECKS PASSED';

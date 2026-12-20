-- Monthly business target: counts new job cards this month, skips onboarded old projects, CEO-only settings.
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
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000b701', 'bt-ceo@gss.test', now(), '{"full_name":"BT CEO"}'),
 ('00000000-0000-0000-0000-00000000b702', 'bt-tech@gss.test', now(), '{"full_name":"BT Tech"}'),
 ('00000000-0000-0000-0000-00000000b703', 'bt-gone@gss.test', now(), '{"full_name":"BT Inactive"}');
update profiles set status = 'active' where email in ('bt-ceo@gss.test', 'bt-tech@gss.test');
update profiles set status = 'inactive' where email = 'bt-gone@gss.test';
update profiles set role = 'admin' where email = 'bt-ceo@gss.test';

delete from projects;
insert into projects (name, customer_name, job_number, capacity_kwp, created_at, onboarded_at) values
 ('A', 'Cust A', 'BT-JC-1', 3,   now(), null),                                        -- this month
 ('B', 'Cust B', 'BT-JC-2', 5.5, now() - interval '1 minute', null),                  -- this month
 ('C', 'Cust C', 'BT-JC-3', 10,  date_trunc('month', now()) - interval '3 days', null), -- last month
 ('D', 'Cust D', 'BT-JC-4', 4,   now(), now()),                                       -- old project onboarded: not counted
 ('E', 'Cust E', null,      2,   now(), null);                                        -- no job card: not counted

-- technician sees the progress
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000b702');
select pg_temp.ok((business_target() ->> 'count')::int = 2, 'two new job cards this month');
select pg_temp.ok((business_target() ->> 'kw')::numeric = 8.5, 'kW this month');
select pg_temp.ok((business_target() ->> 'last_month')::int = 1, 'one last month');
select pg_temp.ok((business_target() ->> 'best_month')::int >= 1, 'best month before this');
select pg_temp.ok((business_target() ->> 'min')::int = 30 and (business_target() ->> 'max')::int = 50, 'default 30 / 50');
select pg_temp.ok(jsonb_array_length(business_target() -> 'jobs') = 2, 'job list');
select pg_temp.ok(business_target() -> 'jobs' -> 0 ->> 'job_number' = 'BT-JC-1', 'newest first');
select pg_temp.ok(not (business_target()::text like '%BT-JC-4%'), 'onboarded project left out');
select pg_temp.ok((business_target(((now() at time zone 'Asia/Kolkata') - interval '1 month')::date) ->> 'count')::int = 1, 'last month view');
select pg_temp.ok((business_target() ->> 'accepted') is not null and (business_target() ->> 'hot') is not null, 'pipeline counts');
select pg_temp.fails($f$select set_business_target(20, 40, 'Go', true)$f$, 'technician cannot set targets');
update business_settings set data = '{"min":1}' where key = 'business_target';   -- RLS: changes nothing
select pg_temp.ok((select (data->>'min')::int = 30 from business_settings where key = 'business_target'), 'unchanged');
commit;

-- inactive user cannot read
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000b703');
select pg_temp.fails($f$select business_target()$f$, 'inactive staff refused');
commit;

-- CEO sets targets
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000b701');
select pg_temp.fails($f$select set_business_target(0, 40, '', true)$f$, 'min 0');
select pg_temp.fails($f$select set_business_target(40, 30, '', true)$f$, 'max below min');
select set_business_target(35, 60, '  Every site visit counts!  ', true);
select pg_temp.ok((business_target() ->> 'min')::int = 35 and (business_target() ->> 'max')::int = 60, 'new targets');
select pg_temp.ok(business_target() ->> 'message' = 'Every site visit counts!', 'message trimmed');
select pg_temp.ok((select count(*) = 1 from audit_log where action_type = 'business_target'), 'audit');
commit;

select 'business_target_v1_test PASSED';

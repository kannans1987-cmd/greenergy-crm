-- Project Manager gives work to everyone except a Sr Admin Manager (pm_everyone_v1.sql).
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
create or replace function pg_temp.give(who text) returns void language sql as $f$
  insert into tasks (title, assigned_to) values ('PME task', who::uuid);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;
-- These checks are about who may give work to whom; working hours for field staff are tested in task_schedule_v1_test.sql
do $$ begin if exists (select 1 from pg_trigger where tgname = 'task_schedule_check') then alter table tasks disable trigger task_schedule_check; end if; end $$;

-- e01 PM · e02 Office Assistant · e03 Jr · e04 Accountant · e05 BDM · e06 Admin manager · e07 Sr · e08 inactive · e09 Technician · e10 second PM
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f7e01', 'pme-pm@gss.test',   now(), '{"full_name":"PME PM"}'),
 ('00000000-0000-0000-0000-0000000f7e02', 'pme-oa@gss.test',   now(), '{"full_name":"PME Office"}'),
 ('00000000-0000-0000-0000-0000000f7e03', 'pme-jr@gss.test',   now(), '{"full_name":"PME Junior"}'),
 ('00000000-0000-0000-0000-0000000f7e04', 'pme-acc@gss.test',  now(), '{"full_name":"PME Accounts"}'),
 ('00000000-0000-0000-0000-0000000f7e05', 'pme-bdm@gss.test',  now(), '{"full_name":"PME BDM"}'),
 ('00000000-0000-0000-0000-0000000f7e06', 'pme-mgr@gss.test',  now(), '{"full_name":"PME Manager"}'),
 ('00000000-0000-0000-0000-0000000f7e07', 'pme-sr@gss.test',   now(), '{"full_name":"PME Senior"}'),
 ('00000000-0000-0000-0000-0000000f7e08', 'pme-off@gss.test',  now(), '{"full_name":"PME Left"}'),
 ('00000000-0000-0000-0000-0000000f7e09', 'pme-tech@gss.test', now(), '{"full_name":"PME Tech"}'),
 ('00000000-0000-0000-0000-0000000f7e10', 'pme-pm2@gss.test',  now(), '{"full_name":"PME PM Two"}');
update profiles set status = 'active' where email like 'pme-%@gss.test';
update profiles set status = 'inactive' where email = 'pme-off@gss.test';
update profiles set allocation_level = 'project' where email in ('pme-pm@gss.test', 'pme-pm2@gss.test');
update profiles set designation = 'Office Assistant' where email = 'pme-oa@gss.test';
update profiles set allocation_level = 'junior' where email = 'pme-jr@gss.test';
update profiles set designation = 'Accountant' where email = 'pme-acc@gss.test';
update profiles set allocation_level = 'bdm' where email = 'pme-bdm@gss.test';
update profiles set role = 'task_manager' where email = 'pme-mgr@gss.test';
update profiles set allocation_level = 'senior' where email = 'pme-sr@gss.test';
update profiles set designation = 'Solar Technician' where email = 'pme-tech@gss.test';

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f7e01');
select pg_temp.give('00000000-0000-0000-0000-0000000f7e01');   -- self
select pg_temp.give('00000000-0000-0000-0000-0000000f7e02');   -- Office Assistant
select pg_temp.give('00000000-0000-0000-0000-0000000f7e03');   -- Jr Admin Manager
select pg_temp.give('00000000-0000-0000-0000-0000000f7e04');   -- Accountant
select pg_temp.give('00000000-0000-0000-0000-0000000f7e05');   -- BDM
select pg_temp.give('00000000-0000-0000-0000-0000000f7e06');   -- Admin manager
select pg_temp.give('00000000-0000-0000-0000-0000000f7e09');   -- Technician
select pg_temp.give('00000000-0000-0000-0000-0000000f7e10');   -- the other Project Manager
select pg_temp.fails($f$select pg_temp.give('00000000-0000-0000-0000-0000000f7e07')$f$, 'PM gives to the Sr Admin Manager');
select pg_temp.fails($f$select pg_temp.give('00000000-0000-0000-0000-0000000f7e08')$f$, 'PM gives to someone deactivated');
select pg_temp.ok(allocation_refusal() like 'A Project Manager can allocate work to anyone except a Sr Admin Manager%', 'refusal text');
commit;
select pg_temp.ok((select count(*) = 8 from tasks where title = 'PME task'), 'eight tasks given');

-- The BDM rule is unchanged: no office assistant
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f7e05');
select pg_temp.fails($f$select pg_temp.give('00000000-0000-0000-0000-0000000f7e02')$f$, 'BDM gives to the office assistant');
commit;

-- Plain staff still cannot give work
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f7e02');
select pg_temp.ok(not can_allocate_to('00000000-0000-0000-0000-0000000f7e09'), 'office assistant cannot allocate');
commit;

select 'ALL PM EVERYONE CHECKS PASSED';

-- One task for several people: one copy each, linked by group_id; all-or-nothing when someone is not allowed.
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
-- These checks are about who may give work to whom; working hours for field staff are tested in task_schedule_v1_test.sql
do $$ begin if exists (select 1 from pg_trigger where tgname = 'task_schedule_check') then alter table tasks disable trigger task_schedule_check; end if; end $$;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f7a01', 'tg-ceo@gss.test',  now(), '{"full_name":"TG CEO"}'),
 ('00000000-0000-0000-0000-0000000f7a02', 'tg-pm@gss.test',   now(), '{"full_name":"TG PM"}'),
 ('00000000-0000-0000-0000-0000000f7a03', 'tg-t1@gss.test',   now(), '{"full_name":"TG Tech 1"}'),
 ('00000000-0000-0000-0000-0000000f7a04', 'tg-t2@gss.test',   now(), '{"full_name":"TG Tech 2"}'),
 ('00000000-0000-0000-0000-0000000f7a05', 'tg-acc@gss.test',  now(), '{"full_name":"TG Accounts"}');
update profiles set status = 'active' where email like 'tg-%@gss.test';
update profiles set role = 'admin' where email = 'tg-ceo@gss.test';
update profiles set allocation_level = 'project' where email = 'tg-pm@gss.test';
update profiles set designation = 'Solar Technician' where email in ('tg-t1@gss.test', 'tg-t2@gss.test');
update profiles set designation = 'Accountant', allocation_level = 'senior' where email = 'tg-acc@gss.test';   -- a Sr: never the PM's to give work (pm_everyone_v1.sql)

-- The PM gives one task to two technicians in one go
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f7a02');
insert into tasks (title, assigned_to, group_id) values
 ('TG clean panels', '00000000-0000-0000-0000-0000000f7a03', '7a000000-0000-0000-0000-0000000000a1'),
 ('TG clean panels', '00000000-0000-0000-0000-0000000f7a04', '7a000000-0000-0000-0000-0000000000a1');
-- Including someone not allowed: nothing is created
select pg_temp.fails($f$insert into tasks (title, assigned_to, group_id) values
 ('TG mixed', '00000000-0000-0000-0000-0000000f7a03', '7a000000-0000-0000-0000-0000000000a2'),
 ('TG mixed', '00000000-0000-0000-0000-0000000f7a05', '7a000000-0000-0000-0000-0000000000a2')$f$, 'group with the Sr Admin Manager');
commit;
select pg_temp.ok((select count(*) = 2 and count(distinct assigned_to) = 2 and bool_and(assigned_by = '00000000-0000-0000-0000-0000000f7a02')
  from tasks where group_id = '7a000000-0000-0000-0000-0000000000a1'), 'two copies, one each, given by the PM');
select pg_temp.ok(not exists (select 1 from tasks where title = 'TG mixed'), 'all or nothing');
select pg_temp.ok((select count(*) = 2 from notifications where title like 'New%task for you' and user_id in ('00000000-0000-0000-0000-0000000f7a03', '00000000-0000-0000-0000-0000000f7a04')), 'each told');

-- Each moves their own copy; cannot touch the group link or the other copy
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f7a03');
update tasks set status = 'in_progress' where group_id = '7a000000-0000-0000-0000-0000000000a1' and assigned_to = auth.uid();
select pg_temp.fails($f$update tasks set group_id = null where assigned_to = auth.uid() and group_id is not null$f$, 'assignee unlinks the copy');
update tasks set status = 'completed' where assigned_to = '00000000-0000-0000-0000-0000000f7a04';
commit;
select pg_temp.ok((select string_agg(status, ',' order by assigned_to) = 'in_progress,pending' from tasks where group_id = '7a000000-0000-0000-0000-0000000000a1'), 'each copy has its own progress');

select 'ALL TASK GROUP CHECKS PASSED';

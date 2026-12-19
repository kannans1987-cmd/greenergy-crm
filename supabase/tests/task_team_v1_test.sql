-- Task teams: every worker on a group task sees the whole team; the alert names the day and the team.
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
 ('00000000-0000-0000-0000-0000000f8b01', 'tt-pm@gss.test',  now(), '{"full_name":"TT PM"}'),
 ('00000000-0000-0000-0000-0000000f8b02', 'tt-a@gss.test',   now(), '{"full_name":"TT Arun"}'),
 ('00000000-0000-0000-0000-0000000f8b03', 'tt-b@gss.test',   now(), '{"full_name":"TT Bala"}'),
 ('00000000-0000-0000-0000-0000000f8b04', 'tt-c@gss.test',   now(), '{"full_name":"TT Chandru"}'),
 ('00000000-0000-0000-0000-0000000f8b05', 'tt-x@gss.test',   now(), '{"full_name":"TT Outsider"}');
update profiles set status = 'active' where email like 'tt-%@gss.test';
update profiles set allocation_level = 'project' where email = 'tt-pm@gss.test';
update profiles set designation = 'Solar Technician', phone = '+91 90000 00000' where email in ('tt-a@gss.test', 'tt-b@gss.test', 'tt-c@gss.test', 'tt-x@gss.test');

-- The PM gives one task to a team of three for 15 Dec, and a solo task to the outsider
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f8b01');
insert into tasks (title, assigned_to, due_date, group_id) values
 ('TT install', '00000000-0000-0000-0000-0000000f8b02', '2026-12-15', '8b000000-0000-0000-0000-0000000000a1'),
 ('TT install', '00000000-0000-0000-0000-0000000f8b03', '2026-12-15', '8b000000-0000-0000-0000-0000000000a1'),
 ('TT install', '00000000-0000-0000-0000-0000000f8b04', '2026-12-15', '8b000000-0000-0000-0000-0000000000a1');
insert into tasks (title, assigned_to) values ('TT solo', '00000000-0000-0000-0000-0000000f8b05');
select pg_temp.ok((select count(*) = 3 from task_team() where group_id = '8b000000-0000-0000-0000-0000000000a1'), 'the giver sees the team');
commit;

-- The alert names the day and the other two
select pg_temp.ok((select title = 'New team task for you' and message like 'TT install · on 15 Dec · team: TT Bala, TT Chandru · from TT PM'
  from notifications where user_id = '00000000-0000-0000-0000-0000000f8b02'), 'Arun told the day and team');
select pg_temp.ok((select message like '%team: TT Arun, TT Bala%' from notifications where user_id = '00000000-0000-0000-0000-0000000f8b04'), 'Chandru told the team');
select pg_temp.ok((select title = 'New task for you' and message not like '%team:%' from notifications where user_id = '00000000-0000-0000-0000-0000000f8b05'), 'solo task alert unchanged');

-- A worker sees the whole team (names, phone, progress) though they see only their own task
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f8b03');
update tasks set status = 'in_progress' where assigned_to = auth.uid();
select pg_temp.ok((select count(*) = 1 from tasks where group_id = '8b000000-0000-0000-0000-0000000000a1'), 'still sees only own copy');
select pg_temp.ok((select count(*) = 3 and bool_and(phone is not null) from task_team() where group_id = '8b000000-0000-0000-0000-0000000000a1'), 'sees all three teammates');
select pg_temp.ok((select status = 'in_progress' from task_team() where assigned_to = auth.uid()), 'own progress shown');
commit;

-- An outsider sees no team
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f8b05');
select pg_temp.ok((select count(*) = 0 from task_team()), 'outsider sees no teams');
commit;
begin; set local role anon;
select pg_temp.fails($f$select * from task_team()$f$, 'anonymous');
commit;

select 'ALL TASK TEAM CHECKS PASSED';

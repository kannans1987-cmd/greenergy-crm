-- Task times and sites: field staff need the day, start / end time and the project or site; alert names them.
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
 ('00000000-0000-0000-0000-0000000f9c01', 'ts-pm@gss.test',  now(), '{"full_name":"TS PM"}'),
 ('00000000-0000-0000-0000-0000000f9c02', 'ts-a@gss.test',   now(), '{"full_name":"TS Arun"}'),
 ('00000000-0000-0000-0000-0000000f9c03', 'ts-o@gss.test',   now(), '{"full_name":"TS Office"}');
update profiles set status = 'active' where email like 'ts-%@gss.test';
update profiles set allocation_level = 'project' where email = 'ts-pm@gss.test';
update profiles set designation = 'Solar Technician' where email = 'ts-a@gss.test';
update profiles set designation = 'Accountant' where email = 'ts-o@gss.test';
insert into projects (id, name, customer_name, status, job_number) values ('9c000000-0000-0000-0000-0000000000a1', 'TS site', 'TS Customer', 'planning', 'GSS/JC/2026-27/0950');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9c01');
-- Field staff: no time, no site → refused
select pg_temp.fails($f$insert into tasks (title, assigned_to, due_date) values ('TS install', '00000000-0000-0000-0000-0000000f9c02', '2026-12-20')$f$, 'technician without times');
select pg_temp.fails($f$insert into tasks (title, assigned_to, due_date, start_time, end_time) values ('TS install', '00000000-0000-0000-0000-0000000f9c02', '2026-12-20', '09:00', '13:00')$f$, 'technician without a site');
select pg_temp.fails($f$insert into tasks (title, assigned_to, due_date, start_time, end_time, site) values ('TS install', '00000000-0000-0000-0000-0000000f9c02', '2026-12-20', '13:00', '09:00', 'X')$f$, 'end before start');
-- With day, time and project → fine; with a typed site instead of a project → fine
insert into tasks (id, title, assigned_to, due_date, start_time, end_time, project_id) values
 ('9c000000-0000-0000-0000-0000000000b1', 'TS install', '00000000-0000-0000-0000-0000000f9c02', '2026-12-20', '09:00', '13:30', '9c000000-0000-0000-0000-0000000000a1');
insert into tasks (title, assigned_to, due_date, start_time, end_time, site) values
 ('TS survey', '00000000-0000-0000-0000-0000000f9c02', '2026-12-20', '14:30', '17:00', '  Lawspet, near bus stand  ');
-- Office staff: no time needed
insert into tasks (title, assigned_to) values ('TS file GST', '00000000-0000-0000-0000-0000000f9c03');
commit;
select pg_temp.ok((select site = 'Lawspet, near bus stand' from tasks where title = 'TS survey'), 'site trimmed');
select pg_temp.ok((select message = 'TS install · on 20 Dec · 9:00 AM to 1:30 PM · at GSS/JC/2026-27/0950 TS Customer · from TS PM'
  from notifications where user_id = '00000000-0000-0000-0000-0000000f9c02' and message like 'TS install%'), 'alert names time and site');
select pg_temp.ok((select message like 'TS survey · on 20 Dec · 2:30 PM to 5:00 PM · at Lawspet, near bus stand%'
  from notifications where user_id = '00000000-0000-0000-0000-0000000f9c02' and message like 'TS survey%'), 'alert names typed site');

-- The technician can still move the task; the PM cannot remove its time
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9c02');
update tasks set status = 'in_progress' where id = '9c000000-0000-0000-0000-0000000000b1';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9c01');
select pg_temp.fails($f$update tasks set start_time = null where id = '9c000000-0000-0000-0000-0000000000b1'$f$, 'clearing the time');
update tasks set end_time = '15:00' where id = '9c000000-0000-0000-0000-0000000000b1';
commit;
-- Old tasks given before this update (no times) can still be progressed
set session_replication_role = replica;
insert into tasks (id, title, assigned_to, due_date) values ('9c000000-0000-0000-0000-0000000000b2', 'TS old', '00000000-0000-0000-0000-0000000f9c02', '2026-12-01');
set session_replication_role = origin;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9c02');
update tasks set status = 'completed' where id = '9c000000-0000-0000-0000-0000000000b2';
commit;
select pg_temp.ok((select status = 'completed' from tasks where id = '9c000000-0000-0000-0000-0000000000b2'), 'old task progressed');

select 'ALL TASK SCHEDULE CHECKS PASSED';

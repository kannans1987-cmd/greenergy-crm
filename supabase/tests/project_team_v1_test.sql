-- Assigning people to a project creates their job card; who may assign; who sees the team.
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

-- e01 CEO · e02 officer · e03 technician · e04 helper · e05 sales · e06 PM · e07 Sr
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f1e01', 'pt-ceo@gss.test',  now(), '{"full_name":"PT CEO"}'),
 ('00000000-0000-0000-0000-0000000f1e02', 'pt-off@gss.test',  now(), '{"full_name":"PT Officer"}'),
 ('00000000-0000-0000-0000-0000000f1e03', 'pt-tech@gss.test', now(), '{"full_name":"PT Tech"}'),
 ('00000000-0000-0000-0000-0000000f1e04', 'pt-help@gss.test', now(), '{"full_name":"PT Helper"}'),
 ('00000000-0000-0000-0000-0000000f1e05', 'pt-sale@gss.test', now(), '{"full_name":"PT Sales"}'),
 ('00000000-0000-0000-0000-0000000f1e06', 'pt-pm@gss.test',   now(), '{"full_name":"PT PM"}'),
 ('00000000-0000-0000-0000-0000000f1e07', 'pt-sr@gss.test',   now(), '{"full_name":"PT Senior"}');
update profiles set status = 'active' where email like 'pt-%@gss.test';
update profiles set role = 'admin' where email = 'pt-ceo@gss.test';
update profiles set designation = 'Solar Technician' where email = 'pt-tech@gss.test';
update profiles set designation = 'Helper' where email = 'pt-help@gss.test';
update profiles set allocation_level = 'project', designation = 'Project Manager' where email = 'pt-pm@gss.test';
update profiles set allocation_level = 'senior' where email = 'pt-sr@gss.test';

insert into projects (id, name, customer_name, status, admin_officer_id) values
 ('f1000000-0000-0000-0000-0000000000a1', 'varalakshmi - 3.42 kW hybrid', 'varalakshmi', 'planning', '00000000-0000-0000-0000-0000000f1e02');

-- The CEO assigns the technician: assignment + job card in one step
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e01');
select pg_temp.ok(assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e03', 'Panel Installer', '2026-12-01') like 'GSS-JC-%', 'CEO assigns the technician, job card number returned');
select pg_temp.ok((select count(*) = 1 from project_employees where project_id = 'f1000000-0000-0000-0000-0000000000a1'), 'CEO sees the team');
select pg_temp.fails($f$select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e03', null, null)$f$, 'a second open job card for the same person');
commit;
select pg_temp.ok((select count(*) = 1 and min(role_in_project) = 'Panel Installer' and min(start_date) = '2026-12-01' and bool_and(status = 'active')
  from job_cards where project_id = 'f1000000-0000-0000-0000-0000000000a1' and employee_id = '00000000-0000-0000-0000-0000000f1e03'), 'one job card with role and start date');
select pg_temp.ok(exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-0000000f1e03' and title = 'New job card for you'), 'technician told');

-- The technician sees the team of their project (attendance and job card screens rely on this)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e03');
select pg_temp.ok((select count(*) = 1 from project_employees where project_id = 'f1000000-0000-0000-0000-0000000000a1'), 'team member sees the team');
select pg_temp.fails($f$select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e04', null, null)$f$, 'staff assign people');
select pg_temp.fails($f$insert into project_employees (project_id, employee_id) values ('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e04')$f$, 'staff add themselves directly');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e05');
select pg_temp.ok((select count(*) = 0 from project_employees where project_id = 'f1000000-0000-0000-0000-0000000000a1'), 'others do not see the team');
commit;

-- The project's officer assigns anyone; the PM only within the PM rule
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e02');
select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e05', 'Liaison', null);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e06');
select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e04', 'Helper', null);
select pg_temp.fails($f$select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e07', null, null)$f$, 'PM assigns the Sr Admin Manager');
commit;
select pg_temp.ok((select count(*) = 3 from job_cards where project_id = 'f1000000-0000-0000-0000-0000000000a1'), 'three job cards');

-- Closed card → the person can get a new one; closed project → no new people
update job_cards set status = 'completed' where project_id = 'f1000000-0000-0000-0000-0000000000a1' and employee_id = '00000000-0000-0000-0000-0000000f1e03';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e01');
select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e03', 'Service', null);
commit;
select pg_temp.ok((select count(*) = 2 from job_cards where project_id = 'f1000000-0000-0000-0000-0000000000a1' and employee_id = '00000000-0000-0000-0000-0000000f1e03')
  and (select count(*) = 1 from project_employees where project_id = 'f1000000-0000-0000-0000-0000000000a1' and employee_id = '00000000-0000-0000-0000-0000000f1e03'), 'new card for a returning person, still one assignment');
update projects set status = 'cancelled' where id = 'f1000000-0000-0000-0000-0000000000a1';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e01');
select pg_temp.fails($f$select assign_to_project('f1000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f1e07', null, null)$f$, 'assign to a closed project');
commit;

select 'ALL PROJECT TEAM CHECKS PASSED';

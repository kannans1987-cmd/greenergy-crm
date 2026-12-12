-- Project Manager sees and works on every project, from the job card to closing; others are unchanged.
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

-- c01 CEO · c02 PM · c03 technician · c04 sales · c05 Sr Admin Manager · c06 officer
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f5c01', 'pma-ceo@gss.test',  now(), '{"full_name":"PMA CEO"}'),
 ('00000000-0000-0000-0000-0000000f5c02', 'pma-pm@gss.test',   now(), '{"full_name":"PMA PM"}'),
 ('00000000-0000-0000-0000-0000000f5c03', 'pma-tech@gss.test', now(), '{"full_name":"PMA Tech"}'),
 ('00000000-0000-0000-0000-0000000f5c04', 'pma-sale@gss.test', now(), '{"full_name":"PMA Sales"}'),
 ('00000000-0000-0000-0000-0000000f5c05', 'pma-sr@gss.test',   now(), '{"full_name":"PMA Senior"}'),
 ('00000000-0000-0000-0000-0000000f5c06', 'pma-off@gss.test',  now(), '{"full_name":"PMA Officer"}');
update profiles set status = 'active' where email like 'pma-%@gss.test';
update profiles set role = 'admin' where email = 'pma-ceo@gss.test';
update profiles set allocation_level = 'project', designation = 'Project Manager' where email = 'pma-pm@gss.test';
update profiles set designation = 'Solar Technician' where email = 'pma-tech@gss.test';
update profiles set allocation_level = 'senior' where email = 'pma-sr@gss.test';

-- A project the PM has nothing to do with, with a job card, a log, an expense and a stage
insert into projects (id, name, customer_name, status, admin_officer_id) values
 ('f5000000-0000-0000-0000-0000000000a1', 'PMA Home', 'PMA Home', 'in_progress', '00000000-0000-0000-0000-0000000f5c06');
insert into job_cards (id, job_card_number, employee_id, project_id, status, current_stage) values
 ('f5000000-0000-0000-0000-0000000000b1', 'PMA-JC-1', '00000000-0000-0000-0000-0000000f5c03', 'f5000000-0000-0000-0000-0000000000a1', 'active', 2);
insert into job_card_logs (job_card_id, employee_id, work_description) values
 ('f5000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000f5c03', 'Structure fixed');
insert into job_card_expenses (job_card_id, recorded_by, category, description, amount) values
 ('f5000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000f5c03', 'travel', 'Auto', 150);
insert into project_stage_history (id, project_id, stage_code, stage_name, status) values
 ('f5000000-0000-0000-0000-0000000000c1', 'f5000000-0000-0000-0000-0000000000a1', 'pma_install', 'Installation', 'pending');

-- The PM sees everything on it
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f5c02');
select pg_temp.ok(exists (select 1 from projects where id = 'f5000000-0000-0000-0000-0000000000a1'), 'PM sees the project');
select pg_temp.ok(exists (select 1 from project_stage_history where project_id = 'f5000000-0000-0000-0000-0000000000a1'), 'PM sees the stages');
select pg_temp.ok(exists (select 1 from job_cards where id = 'f5000000-0000-0000-0000-0000000000b1'), 'PM sees the job card');
select pg_temp.ok(exists (select 1 from job_card_logs where job_card_id = 'f5000000-0000-0000-0000-0000000000b1'), 'PM sees the daily log');
select pg_temp.ok(exists (select 1 from job_card_expenses where job_card_id = 'f5000000-0000-0000-0000-0000000000b1'), 'PM sees the expense');
select pg_temp.ok(can_work_on_project('f5000000-0000-0000-0000-0000000000a1'), 'PM can work on the project (commissioning)');
-- … and works on it
update project_stage_history set status = 'in_progress' where id = 'f5000000-0000-0000-0000-0000000000c1';
update job_cards set current_stage = 3 where id = 'f5000000-0000-0000-0000-0000000000b1';
update projects set name = 'PMA Home (checked)' where id = 'f5000000-0000-0000-0000-0000000000a1';
select pg_temp.fails($f$update projects set admin_officer_id = auth.uid() where id = 'f5000000-0000-0000-0000-0000000000a1'$f$, 'PM appoints the officer');
update job_card_expenses set approved = true where job_card_id = 'f5000000-0000-0000-0000-0000000000b1';   -- refused quietly (0 rows)
-- Adding people keeps the PM rule
select assign_to_project('f5000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f5c02', 'Site lead', null);
select pg_temp.fails($f$select assign_to_project('f5000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000f5c04', null, null)$f$, 'PM adds sales staff');
commit;
select pg_temp.ok((select status = 'in_progress' from project_stage_history where id = 'f5000000-0000-0000-0000-0000000000c1'), 'PM moved the stage');
select pg_temp.ok((select current_stage = 3 from job_cards where id = 'f5000000-0000-0000-0000-0000000000b1'), 'PM moved the job card stage');
select pg_temp.ok((select name = 'PMA Home (checked)' and admin_officer_id = '00000000-0000-0000-0000-0000000f5c06' from projects where id = 'f5000000-0000-0000-0000-0000000000a1'), 'PM updated the project, officer unchanged');
select pg_temp.ok(not (select approved from job_card_expenses where job_card_id = 'f5000000-0000-0000-0000-0000000000b1'), 'expense still not approved');
select pg_temp.ok(position('is_project_manager()' in pg_get_functiondef('attendance_clock_in(uuid,text,text,uuid,double precision,double precision,double precision,text,uuid,text,text,uuid)'::regprocedure)) > 0, 'site clock-in allows the PM');

-- Others unchanged
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f5c04');
select pg_temp.ok(not exists (select 1 from projects where id = 'f5000000-0000-0000-0000-0000000000a1'), 'sales staff do not see it');
select pg_temp.ok(not exists (select 1 from job_cards where id = 'f5000000-0000-0000-0000-0000000000b1'), 'sales staff do not see the job card');
update job_cards set current_stage = 9 where id = 'f5000000-0000-0000-0000-0000000000b1';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f5c05');
select pg_temp.ok(not exists (select 1 from job_card_logs where job_card_id = 'f5000000-0000-0000-0000-0000000000b1'), 'Sr does not get the PM view');
commit;
select pg_temp.ok((select current_stage = 3 from job_cards where id = 'f5000000-0000-0000-0000-0000000000b1'), 'staff cannot move the job card');

-- A PM who leaves (inactive) loses it
update profiles set status = 'inactive' where email = 'pma-pm@gss.test';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f5c02');
select pg_temp.ok(not is_project_manager(), 'inactive PM is not a PM');
select pg_temp.ok(not exists (select 1 from job_cards where id = 'f5000000-0000-0000-0000-0000000000b1'), 'inactive PM sees no job cards');
commit;

select 'ALL PROJECT MANAGER ACCESS CHECKS PASSED';

-- Last Planner System + CPM (planning_v1.sql).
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

-- l01 CEO · l02 Project Manager · l03 technician · l04 helper · l05 sales staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000d801', 'lp2-ceo@gss.test',  now(), '{"full_name":"LP2 CEO"}'),
 ('00000000-0000-0000-0000-00000000d802', 'lp2-pm@gss.test',   now(), '{"full_name":"LP2 PM"}'),
 ('00000000-0000-0000-0000-00000000d803', 'lp2-tech@gss.test', now(), '{"full_name":"LP2 Tech"}'),
 ('00000000-0000-0000-0000-00000000d804', 'lp2-help@gss.test', now(), '{"full_name":"LP2 Helper"}'),
 ('00000000-0000-0000-0000-00000000d805', 'lp2-bde@gss.test',  now(), '{"full_name":"LP2 Sales"}');
update profiles set status = 'active' where email like 'lp2-%@gss.test';
update profiles set role = 'admin' where email = 'lp2-ceo@gss.test';
update profiles set allocation_level = 'project' where email = 'lp2-pm@gss.test';
update profiles set designation = 'Technician' where email = 'lp2-tech@gss.test';
update profiles set designation = 'Helper' where email = 'lp2-help@gss.test';

-- A commercial job (no subsidy) starting today
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source, lead_temperature, accepted_via, accepted_by_name)
values ('10000000-0000-0000-0000-00000000d001', 'Plan Cust', '9000000092', 'commercial', 'ongrid', 'puducherry', 'customer_accepted', 10, 500000, 'phone', 'hot', 'staff', 'Plan Cust');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d801');
select convert_quotation_to_project('10000000-0000-0000-0000-00000000d001');
commit;
create temp table jp as select id from projects where quotation_id = '10000000-0000-0000-0000-00000000d001';
grant select on jp to authenticated;
update projects set start_date = ist_today(), target_commissioning = ist_today() + 40 where id = (select id from jp);
create or replace function pg_temp.st(c text) returns jsonb language sql as $f$
  select x from jsonb_array_elements(cpm_calc((select id from jp)) -> 'stages') x where x ->> 'code' = c $f$;
grant execute on function pg_temp.st(text) to authenticated;

-- ═══ CPM ═══
select pg_temp.ok((pg_temp.st('design') ->> 'ef')::date = ist_today() + 7, 'design finishes day 7 (1 + 3 + 3)');
select pg_temp.ok((pg_temp.st('discom_inspection') ->> 'es')::date = ist_today() + 29, 'inspection waits for testing (day 29), not the DISCOM application');
select pg_temp.ok((cpm_calc((select id from jp)) ->> 'forecast_commissioning')::date = ist_today() + 45, 'commissioning forecast day 45');
select pg_temp.ok((cpm_calc((select id from jp)) ->> 'days_late')::int = 5, '5 days later than the target');
select pg_temp.ok((pg_temp.st('material_delivery') ->> 'critical')::boolean and (pg_temp.st('material_delivery') ->> 'float')::int = 0, 'material delivery is critical');
select pg_temp.ok((pg_temp.st('discom_application') ->> 'float')::int = 18 and not (pg_temp.st('discom_application') ->> 'critical')::boolean, 'DISCOM application has 18 days of float');
select pg_temp.ok((pg_temp.st('final_payment') ->> 'float')::int = 5, 'final payment has 5 days of float');
select pg_temp.ok(pg_temp.st('pmsg_application') ->> 'status' = 'skipped' and pg_temp.st('first_service') is null, 'skipped and after-handover milestones');

-- The first three milestones done; design took 2 days longer
update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code in ('order_confirmed', 'site_survey');
update project_stage_history set status = 'in_progress', started_at = now() where project_id = (select id from jp) and stage_code = 'design';
select pg_temp.ok((pg_temp.st('design') ->> 'ef')::date = ist_today() + 3, 'running milestone: starts at its start, takes its duration');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d805');
select pg_temp.fails($f$select set_stage_plan((select id from jp), 'material_delivery', 20, null)$f$, 'sales staff changes the plan');
select pg_temp.fails($f$select project_cpm((select id from jp))$f$, 'staff not on the job reads its plan');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d802');
select set_stage_plan((select id from jp), 'material_delivery', 20, null);
select pg_temp.ok((project_cpm((select id from jp)) ->> 'forecast_commissioning')::date = ist_today() + 51, 'longer delivery moves commissioning');
select pg_temp.fails($f$select set_stage_plan((select id from jp), 'design', null, array['testing'])$f$, 'waiting for a later milestone');
select pg_temp.fails($f$select set_stage_plan((select id from jp), 'design', 400, null)$f$, 'duration over a year');
select pg_temp.ok(apply_cpm_dates((select id from jp)) > 5, 'forecast dates copied into the plan');
commit;
select pg_temp.ok((select planned_date = ist_today() + 51 from project_stage_history where project_id = (select id from jp) and stage_code = 'commissioning'), 'commissioning planned date set');
select pg_temp.ok((select planned_date = ist_today() from project_stage_history where project_id = (select id from jp) and stage_code = 'order_confirmed'), 'done milestones keep their planned date');

-- ═══ Constraints and promises ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d802');
select add_constraint((select id from jp), 'structure_work', 'material', 'Structure steel not yet delivered', '00000000-0000-0000-0000-00000000d802', ist_today() + 1);
select pg_temp.fails($f$select add_commitment(ist_today(), (select id from jp), 'structure_work', 'Erect structure', '00000000-0000-0000-0000-00000000d803', array['00000000-0000-0000-0000-00000000d804']::uuid[])$f$, 'promise with an open constraint');
select pg_temp.ok(jsonb_array_length(project_cpm((select id from jp)) -> 'constraints') = 1, 'constraint listed on the job');
select pg_temp.fails($f$select clear_constraint((select id from lps_constraints limit 1), '')$f$, 'clear needs a note');
select clear_constraint((select id from lps_constraints where description like 'Structure steel%'), 'Delivered today');
select add_commitment(ist_today(), (select id from jp), 'structure_work', 'Erect structure', '00000000-0000-0000-0000-00000000d803', array['00000000-0000-0000-0000-00000000d804']::uuid[]);
select add_commitment(ist_today(), (select id from jp), null, 'Lay DC cable trays', '00000000-0000-0000-0000-00000000d803', null);
select add_commitment(ist_today(), null, null, 'Service visit, cleaning', '00000000-0000-0000-0000-00000000d804', null);
select pg_temp.fails($f$select add_commitment(ist_today() - 10, null, null, 'Last month work', '00000000-0000-0000-0000-00000000d803', null)$f$, 'planning an old week');
commit;
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000d804' and type = 'weekly_plan' and title like 'Weekly plan%' and message like 'Erect%'), 'crew told');

update business_settings set data = data || '{"max_per_person_day": 3}'::jsonb where key = 'planning';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d801');
select add_commitment(ist_today(), null, null, 'Office inverter check', '00000000-0000-0000-0000-00000000d803', null);
select pg_temp.fails($f$select add_commitment(ist_today(), null, null, 'One more for the tech', '00000000-0000-0000-0000-00000000d803', null)$f$, 'load levelling: 4th promise refused');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d805');
select pg_temp.fails($f$select add_commitment(ist_today(), null, null, 'Sales plans field work', '00000000-0000-0000-0000-00000000d803', null)$f$, 'sales staff makes the plan');
select pg_temp.ok(jsonb_array_length(weekly_plan(ist_today()) -> 'rows') = 4, 'everyone sees the weekly plan');
select pg_temp.fails($f$select close_commitment((select id from lps_commitments where description = 'Erect structure'), true, null, null)$f$, 'someone else closes a promise');
select pg_temp.fails($f$select lookahead(6)$f$, 'look-ahead for planners only');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d803');
select close_commitment((select id from lps_commitments where description = 'Erect structure'), true, null, null);
select pg_temp.fails($f$select close_commitment((select id from lps_commitments where description = 'Lay DC cable trays'), false, null, null)$f$, 'not done without a reason');
select close_commitment((select id from lps_commitments where description = 'Lay DC cable trays'), false, 'material', 'Trays short by 6 m');
select close_commitment((select id from lps_commitments where description = 'Office inverter check'), true, null, null);
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d802');
select pg_temp.ok((weekly_plan(ist_today()) -> 'ppc' ->> 'pct')::int = 67 and (weekly_plan(ist_today()) -> 'ppc' ->> 'open')::int = 1, 'PPC 2 of 3 closed = 67%, one still open');
select pg_temp.ok((select (x -> 'days' -> (extract(isodow from ist_today())::int - 1) ->> 'promises')::int = 3
                     from jsonb_array_elements(weekly_plan(ist_today()) -> 'load') x where x ->> 'name' = 'LP2 Tech'), 'tech has 3 promises today');
select pg_temp.ok((select (x ->> 'field')::boolean from jsonb_array_elements(weekly_plan(ist_today()) -> 'load') x where x ->> 'name' = 'LP2 Helper'), 'helper is field crew');
select pg_temp.ok(ppc_report(4) -> 'reasons' -> 0 ->> 'reason' = 'material', 'reasons Pareto');
select pg_temp.ok((select (x ->> 'pct')::int = 67 from jsonb_array_elements(ppc_report(4) -> 'people') x where x ->> 'name' = 'LP2 Tech'), 'PPC per person');
select pg_temp.ok((select count(*) >= 3 from jsonb_array_elements(lookahead(6) -> 'rows') x where x ->> 'project_id' = (select id::text from jp)), 'look-ahead lists the job''s next milestones');
select pg_temp.fails($f$select set_planning_settings('{"ppc_target": 90}')$f$, 'PM changes settings');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d801');
select set_planning_settings('{"ppc_target": 85, "cpm": {"testing": {"dur": 1, "deps": ["inverter_electrical"]}}}');
select pg_temp.ok((planning_cfg() ->> 'ppc_target')::int = 85 and (planning_cfg() -> 'cpm' -> 'testing' ->> 'dur')::int = 1 and planning_cfg() -> 'cpm' ? 'design', 'settings saved, other durations kept');
select pg_temp.fails($f$select set_planning_settings('{"cpm": {"testing": {"dur": -1}}}')$f$, 'negative duration');
commit;

select pg_temp.ok((select count(*) >= 2 from audit_log where action_type in ('stage_plan_set', 'cpm_dates_applied')), 'audit trail');
select 'ALL PLANNING CHECKS PASSED';

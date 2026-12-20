-- Quality: ISO 9001 inspections, release gate, NCR workflow and Six Sigma figures (quality_v1.sql).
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

-- q01 CEO · q02 Project Manager · q03 site engineer on the job · q04 technician on the job · q05 admin manager
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000f901', 'qa-ceo@gss.test', now(), '{"full_name":"QA CEO"}'),
 ('00000000-0000-0000-0000-00000000f902', 'qa-pm@gss.test',  now(), '{"full_name":"QA PM"}'),
 ('00000000-0000-0000-0000-00000000f903', 'qa-eng@gss.test', now(), '{"full_name":"QA Engineer"}'),
 ('00000000-0000-0000-0000-00000000f904', 'qa-tech@gss.test', now(), '{"full_name":"QA Tech"}'),
 ('00000000-0000-0000-0000-00000000f905', 'qa-mgr@gss.test', now(), '{"full_name":"QA Manager"}');
update profiles set status = 'active' where email like 'qa-%@gss.test';
update profiles set role = 'admin' where email = 'qa-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'qa-mgr@gss.test';
update profiles set allocation_level = 'project' where email = 'qa-pm@gss.test';
update profiles set designation = 'Site Engineer' where email = 'qa-eng@gss.test';
update profiles set designation = 'Technician' where email = 'qa-tech@gss.test';

insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source, lead_temperature, accepted_via, accepted_by_name)
values ('10000000-0000-0000-0000-00000000f001', 'Quality Cust', '9000000093', 'commercial', 'ongrid', 'puducherry', 'customer_accepted', 5, 300000, 'phone', 'hot', 'staff', 'Quality Cust');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f901');
select convert_quotation_to_project('10000000-0000-0000-0000-00000000f001');
commit;
create temp table jp as select id from projects where quotation_id = '10000000-0000-0000-0000-00000000f001';
grant select on jp to authenticated;
insert into project_employees (project_id, employee_id, role_in_project) values
 ((select id from jp), '00000000-0000-0000-0000-00000000f903', 'Site engineer'),
 ((select id from jp), '00000000-0000-0000-0000-00000000f904', 'Technician');
-- the gate applies to jobs started from today in this test
update business_settings set data = data || jsonb_build_object('applies_from', ist_today()) where key = 'quality';

create or replace function pg_temp.all_pass(stage text) returns jsonb language sql as $f$
  select jsonb_object_agg(x ->> 'key', jsonb_build_object('result', 'pass')) from jsonb_array_elements(quality_cfg() -> 'checklists' -> stage) x $f$;
grant execute on function pg_temp.all_pass(text) to authenticated;

-- ═══ Release gate ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f902');
select pg_temp.fails($f$update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'structure_work'$f$, 'structure done without inspection');
update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'site_survey';
commit;
select pg_temp.ok((select status = 'completed' from project_stage_history where project_id = (select id from jp) and stage_code = 'site_survey'), 'stages without a checklist are not gated');

-- ═══ Who inspects ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f904');
select pg_temp.fails($f$select submit_inspection((select id from jp), 'structure_work', pg_temp.all_pass('structure_work'), null, null)$f$, 'technician inspects his own work');
select pg_temp.ok((project_quality((select id from jp)) ->> 'can_inspect')::boolean = false, 'technician sees the checklist but cannot inspect');
commit;

-- ═══ A failed inspection → NCR; the second passes ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f903');
select pg_temp.fails($f$select submit_inspection((select id from jp), 'structure_work', '{"layout": {"result": "pass"}}', null, null)$f$, 'unanswered items');
select pg_temp.fails($f$select submit_inspection((select id from jp), 'structure_work', pg_temp.all_pass('structure_work') || '{"waterproof": {"result": "na"}}', null, null)$f$, 'critical item not applicable');
select pg_temp.fails($f$select submit_inspection((select id from jp), 'structure_work', pg_temp.all_pass('structure_work') || '{"waterproof": {"result": "fail"}}', null, null)$f$, 'fail without a note');
select submit_inspection((select id from jp), 'structure_work',
  pg_temp.all_pass('structure_work') || '{"waterproof": {"result": "fail", "note": "Two anchor holes not sealed"}, "level": {"result": "na"}}', array['https://x/p1.jpg'], 'East roof');
commit;
select pg_temp.ok((select not passed and failed = 1 and checked = 5 and attempt = 1 from quality_inspections where project_id = (select id from jp)), 'attempt 1 failed: 1 of 5 checked');
select pg_temp.ok((select source = 'inspection' and severity = 'major' and status = 'open' and description like '%anchor holes%' from quality_ncrs where project_id = (select id from jp)), 'NCR opened automatically (major: critical item)');
select pg_temp.ok((select count(*) >= 1 from notifications where type = 'ncr'), 'NCR alert sent');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f902');
select pg_temp.fails($f$update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'structure_work'$f$, 'done after a failed inspection');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f903');
select submit_inspection((select id from jp), 'structure_work', pg_temp.all_pass('structure_work'), null, 'Sealed and re-checked');
select submit_inspection((select id from jp), 'panel_installation', pg_temp.all_pass('panel_installation'), null, null);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f902');
update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'structure_work';
commit;
select pg_temp.ok((select status = 'completed' from project_stage_history where project_id = (select id from jp) and stage_code = 'structure_work'), 'done once the inspection passed');

-- ═══ NCR workflow ═══
create temp table jn as select id from quality_ncrs where project_id = (select id from jp);
grant select on jn to authenticated;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f904');
select pg_temp.fails($f$select ncr_analyse((select id from jn), array['a','b'], 'Root cause here', 'method', null, 'Corrective action here', null, auth.uid(), ist_today() + 2)$f$, 'technician analyses');
select raise_ncr((select id from jp), 'panel_installation', 'staff', 'material', 'minor', 'One panel frame scratched while lifting', 'Panel swapped with a spare', null);
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f902');
select pg_temp.fails($f$select ncr_analyse((select id from jn), array['Holes not sealed'], 'Sealant ran out at site', 'material', null, 'Add sealant to the structure kit list', null, '00000000-0000-0000-0000-00000000f904', ist_today() + 2)$f$, 'only one why');
select pg_temp.fails($f$select ncr_analyse((select id from jn), array['Holes not sealed', 'Sealant ran out'], 'Sealant ran out at site', 'luck', null, 'Add sealant to the structure kit list', null, '00000000-0000-0000-0000-00000000f904', ist_today() + 2)$f$, 'bad 6M category');
select ncr_analyse((select id from jn), array['Holes not sealed', 'Sealant ran out at site', 'Kit list has no sealant', ''], 'Structure kit list does not include sealant',
                   'method', 'waterproofing', 'Add sealant (2 tubes per kW) to the structure kit list', 'Check kit list before dispatch', '00000000-0000-0000-0000-00000000f904', ist_today() + 2);
commit;
select pg_temp.ok((select status = 'action' and array_length(whys, 1) = 3 and category = 'waterproofing' and owner_id = '00000000-0000-0000-0000-00000000f904' from quality_ncrs where id = (select id from jn)), 'root cause recorded (3 whys)');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f904');
select ncr_action_done((select id from jn), 'Kit list updated; sealant added to the store', 1500);
select pg_temp.fails($f$select ncr_verify((select id from jn), true, 'I checked it')$f$, 'owner verifies own action');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f905');
select ncr_verify((select id from jn), false, 'Store has no sealant yet');
commit;
select pg_temp.ok((select status = 'action' and reopened = 1 from quality_ncrs where id = (select id from jn)), 'not effective: back to action');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f904');
select ncr_action_done((select id from jn), 'Sealant bought, 20 tubes in store', 1500);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f905');
select ncr_verify((select id from jn), true, 'Saw 20 tubes in store and the new kit list');
select pg_temp.fails($f$select ncr_cancel((select id from jn), 'Changed my mind')$f$, 'cancel a closed NCR');
commit;
select pg_temp.ok((select status = 'closed' and verified_by_name = 'QA Manager' and rework_cost = 1500 from quality_ncrs where id = (select id from jn)), 'closed after verification');

-- ═══ Six Sigma figures ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f902');
create temp table qd as select quality_dashboard(ist_today() - 30, ist_today()) d;
commit;
select pg_temp.ok((select (d ->> 'inspections')::int = 3 from qd), '3 inspections');
select pg_temp.ok((select (d -> 'ftr' ->> 'first')::int = 2 and (d -> 'ftr' ->> 'passed')::int = 1 and (d -> 'ftr' ->> 'pct')::numeric = 50 from qd), 'first-time-right 1 of 2 = 50%');
select pg_temp.ok((select (d ->> 'defects')::int = 1 and (d ->> 'opportunities')::int = 17 from qd), '1 defect in 17 opportunities (5 + 6 + 6)');
select pg_temp.ok((select (d ->> 'dpmo')::int = 58824 and (d ->> 'sigma')::numeric between 3.0 and 3.1 from qd), 'DPMO 58,824 ≈ 3.0 sigma');
select pg_temp.ok((select (d -> 'ncr' ->> 'raised')::int = 2 and (d -> 'ncr' ->> 'open')::int = 1 and (d -> 'ncr' ->> 'copq')::int = 1500 from qd), 'NCR counts and cost of poor quality');
select pg_temp.ok((select jsonb_array_length(d -> 'pchart') = 1 and (d -> 'pchart' -> 0 ->> 'p')::numeric = 0.0588 from qd), 'p-chart point');
select pg_temp.ok(sigma_level(3.4) = 6 and sigma_level(66807) = 3 and sigma_level(6210) = 4, 'sigma table');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f904');
select pg_temp.fails($f$select quality_dashboard(null, null)$f$, 'technician opens the dashboard');
select pg_temp.ok(jsonb_array_length(ncr_list('all')) = 2, 'technician on the job sees its NCRs');
select pg_temp.fails($f$select set_quality_settings('{"gate": false}')$f$, 'technician changes settings');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f901');
select set_quality_settings(jsonb_build_object('ncr_due_days', 5, 'checklists', jsonb_build_object('handover', jsonb_build_array(
  jsonb_build_object('key', 'manuals', 'label', 'Manuals and warranty cards given', 'critical', true)))));
select pg_temp.ok(quality_cfg() -> 'checklists' ? 'handover' and quality_cfg() -> 'checklists' ? 'testing' and (quality_cfg() ->> 'ncr_due_days')::int = 5, 'checklist added, others kept');
select pg_temp.fails($f$select set_quality_settings('{"checklists": {"commissioning": [{"key": "a", "label": "Something long"}]}}')$f$, 'commissioning has its own checklist');
-- the CEO may override the gate
update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'testing';
commit;

select 'ALL QUALITY CHECKS PASSED';

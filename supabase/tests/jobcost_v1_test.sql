-- Job costing + Earned Value Management (jobcost_v1.sql).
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

-- j01 CEO · j02 admin manager · j03 Project Manager · j04 staff (site crew) · j05 staff with margin access
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000c901', 'jc-ceo@gss.test', now(), '{"full_name":"JC CEO"}'),
 ('00000000-0000-0000-0000-00000000c902', 'jc-mgr@gss.test', now(), '{"full_name":"JC Manager"}'),
 ('00000000-0000-0000-0000-00000000c903', 'jc-pm@gss.test',  now(), '{"full_name":"JC PM"}'),
 ('00000000-0000-0000-0000-00000000c904', 'jc-crew@gss.test', now(), '{"full_name":"JC Crew"}'),
 ('00000000-0000-0000-0000-00000000c905', 'jc-acc@gss.test', now(), '{"full_name":"JC Accounts"}');
update profiles set status = 'active' where email like 'jc-%@gss.test';
update profiles set role = 'admin' where email = 'jc-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'jc-mgr@gss.test';
update profiles set allocation_level = 'project' where email = 'jc-pm@gss.test';
update profiles set price_access = 'prices_and_margin' where email = 'jc-acc@gss.test';

-- A quotation sold at ₹2,00,000 before GST, costed at ₹1,60,000, made into a job card
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, admin_system_cost, source)
values ('10000000-0000-0000-0000-00000000c001', 'Cost Cust', '9000000091', 'commercial', 'ongrid', 'puducherry', 'customer_accepted', 4, 217800, 200000, 'phone');
update quotation_requests set lead_temperature = 'hot', accepted_via = 'staff', accepted_by_name = 'Cost Cust' where id = '10000000-0000-0000-0000-00000000c001';
insert into quotation_costings (quotation_id, data) values ('10000000-0000-0000-0000-00000000c001', jsonb_build_object(
  'subtotal', 160000, 'lines', jsonb_build_array(
    jsonb_build_object('label', 'Solar panels', 'amount', 90000),
    jsonb_build_object('label', 'Inverter', 'amount', 30000),
    jsonb_build_object('label', 'Installation labour', 'amount', 25000),
    jsonb_build_object('label', 'Transport', 'amount', 5000),
    jsonb_build_object('label', 'Net meter & DISCOM fees', 'amount', 10000))));
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c901');
select convert_quotation_to_project('10000000-0000-0000-0000-00000000c001');
commit;
create temp table jp as select id from projects where quotation_id = '10000000-0000-0000-0000-00000000c001';
grant select on jp to authenticated;

-- Simple weights for the test: material delivery 50, structure 50, everything else 0; both planned for yesterday
update business_settings set data = data || '{"weights": {"material_delivery": 50, "structure_work": 50}, "labour_rate_hour": 125}'::jsonb where key = 'job_costing';
update project_stage_history set planned_date = ist_today() - 1 where project_id = (select id from jp) and stage_code in ('material_delivery', 'structure_work');
update project_stage_history set status = 'completed', actual_date = ist_today() where project_id = (select id from jp) and stage_code = 'material_delivery';

-- 2 attendance days of 9 h on the job (hours come from the clock times); the crew member's own rate is ₹150 an hour
insert into attendance (employee_id, project_id, date, clock_in_time, clock_out_time, total_hours) values
 ('00000000-0000-0000-0000-00000000c904', (select id from jp), ist_today() - 2, now() - interval '2 days 9 hours', now() - interval '2 days', 9),
 ('00000000-0000-0000-0000-00000000c904', (select id from jp), ist_today() - 1, now() - interval '1 day 9 hours', now() - interval '1 day', 9);

-- ═══ Who may enter costs ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c904');
select pg_temp.fails($f$select add_job_cost((select id from jp), 'material', 'Cable roll', 1, 'roll', 4000, ist_today(), null, null)$f$, 'site crew enters a cost');
select pg_temp.fails($f$select job_costing((select id from jp))$f$, 'site crew opens job costing');
select pg_temp.fails($f$select job_costing_overview('active')$f$, 'site crew opens the overview');
select pg_temp.fails($f$insert into job_costs (project_id, category, description, rate, amount, cost_date) values ((select id from jp), 'other', 'direct', 1, 1, ist_today())$f$, 'direct insert');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c903');
select add_job_cost((select id from jp), 'material', 'Panels and inverter from distributor', 1, 'lot', 70000, ist_today() - 1, 'Distributor', 'INV-1');
select add_job_cost((select id from jp), 'transport', 'Mini truck to site', 1, 'trip', 5000, ist_today() - 1, null, null);
select pg_temp.fails($f$select add_job_cost((select id from jp), 'material', 'Future bill', 1, 'lot', 100, ist_today() + 1, null, null)$f$, 'cost dated in the future');
select pg_temp.fails($f$select add_job_cost((select id from jp), 'fuel', 'Diesel', 1, 'l', 100, ist_today(), null, null)$f$, 'unknown category');
select pg_temp.fails($f$select add_job_cost((select id from jp), 'other', 'x', 1, 'l', 100, ist_today(), null, null)$f$, 'no description');
select pg_temp.ok(job_costing((select id from jp)) -> 'summary' = 'null'::jsonb, 'PM does not see budget or margin');
select pg_temp.ok(jsonb_array_length(job_costing((select id from jp)) -> 'lines') = 2, 'PM sees own lines');
select pg_temp.fails($f$select job_costing_overview('active')$f$, 'PM opens the margin overview');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c902');
select add_job_cost((select id from jp), 'other', 'Wrong entry to be voided', 1, 'nos', 9999, ist_today(), null, null);
select pg_temp.ok(jsonb_array_length(job_costing((select id from jp)) -> 'lines') = 1, 'manager sees only own lines without margin access');
select pg_temp.fails($f$select void_job_cost((select id from job_costs where description like 'Wrong%'), 'no')$f$, 'void needs a reason');
select void_job_cost((select id from job_costs where description like 'Wrong%'), 'Entered on the wrong job card');
select pg_temp.fails($f$select set_job_budget((select id from jp), 100000, 'Manager tries')$f$, 'manager sets a budget');
commit;

-- ═══ The CEO's numbers ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c901');
select set_labour_rate('00000000-0000-0000-0000-00000000c904', 150);
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c905');
create temp table js as select job_costing((select id from jp)) -> 'summary' s;
commit;
select pg_temp.ok((select (s->>'revenue')::numeric = 200000 from js), 'revenue = pre-GST price');
select pg_temp.ok((select s->>'bac_source' = 'costing' and (s->>'bac')::numeric = 160000 from js), 'budget from the quotation costing');
select pg_temp.ok((select (s->'planned'->>'labour')::numeric = 25000 and (s->'planned'->>'transport')::numeric = 5000
                      and (s->'planned'->>'liaison')::numeric = 10000 and (s->'planned'->>'material')::numeric = 120000 from js), 'planned cost by bucket');
select pg_temp.ok((select (s->'labour'->>'hours')::numeric = 18 and (s->'labour'->>'cost')::numeric = 2700 from js), 'labour 18 h × ₹150');
select pg_temp.ok((select (s->>'ac')::numeric = 77700 from js), 'actual cost 70,000 + 5,000 + 2,700 (voided line left out)');
select pg_temp.ok((select (s->>'pct_complete')::numeric = 50 and (s->>'ev')::numeric = 80000 from js), 'earned value = half the budget');
select pg_temp.ok((select (s->>'pct_planned')::numeric = 100 and (s->>'pv')::numeric = 160000 from js), 'planned value = whole budget');
select pg_temp.ok((select (s->>'cpi')::numeric = 1.03 and (s->>'spi')::numeric = 0.5 from js), 'CPI 1.03, SPI 0.50');
select pg_temp.ok((select (s->>'eac')::numeric between 155360 and 155380 from js), 'EAC = AC + (BAC − EV) ÷ CPI');
select pg_temp.ok((select s->>'flag' = 'behind' from js), 'flagged behind plan');
select pg_temp.ok((select (s->>'planned_margin')::numeric = 40000 and (s->>'planned_margin_pct')::numeric = 20 from js), 'planned margin 20%');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c905');
select pg_temp.ok((job_costing_overview('active') -> 'totals' ->> 'jobs')::int >= 1, 'margin-access staff see the overview');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(job_costing_overview('active') -> 'rows') r where r->>'project_id' = (select id::text from jp)), 'job in the overview');
select pg_temp.fails($f$select set_job_costing_settings('{"labour_rate_hour": 200}')$f$, 'non-CEO changes settings');
select pg_temp.fails($f$select labour_rate_list()$f$, 'non-CEO sees labour rates');
commit;

-- Over budget: a big extra material bill
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c901');
select add_job_cost((select id from jp), 'material', 'Extra structure steel', 1, 'lot', 40000, ist_today(), null, null);
select pg_temp.ok(job_costing((select id from jp)) -> 'summary' ->> 'flag' = 'over_budget', 'over budget flagged (CPI below 0.95)');
select pg_temp.fails($f$select set_job_costing_settings('{"weights": {"structure_work": -5}}')$f$, 'negative weight');
select pg_temp.fails($f$select set_job_budget((select id from jp), 150000, '')$f$, 'manual budget needs a note');
select set_job_budget((select id from jp), 150000, 'Customer reduced the scope');
select pg_temp.ok(job_costing((select id from jp)) -> 'summary' ->> 'bac_source' = 'manual', 'manual budget used');
select set_job_budget((select id from jp), null, null);
select pg_temp.ok(job_costing((select id from jp)) -> 'summary' ->> 'bac_source' = 'costing', 'back to the costing');
select set_job_costing_settings('{"labour_rate_hour": 140, "target_margin_pct": 25}');
select pg_temp.ok((job_cost_cfg() ->> 'labour_rate_hour')::numeric = 140 and job_cost_cfg() -> 'weights' ? 'material_delivery', 'settings saved, weights kept');
select pg_temp.ok(jsonb_array_length(labour_rate_list()) >= 4, 'CEO sees labour rates');
commit;

-- A job card without a costing: budget estimated from the target margin
insert into projects (name, customer_name, status, order_value, capacity_kwp) values ('Old job', 'Old Cust', 'in_progress', 108900, 2);
select pg_temp.ok((select (job_cost_calc(id) ->> 'bac_source') = 'estimate' and (job_cost_calc(id) ->> 'revenue')::numeric = 100000
                          and (job_cost_calc(id) ->> 'bac')::numeric = 75000 from projects where name = 'Old job'), 'estimate = revenue × (1 − 25%)');

select pg_temp.ok((select count(*) >= 4 from audit_log where action_type in ('job_cost_added', 'job_cost_voided', 'job_budget_set')), 'audit trail');
select 'ALL JOB COSTING CHECKS PASSED';

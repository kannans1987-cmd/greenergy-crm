-- Job card closure: updates at any time; "Completed" only when every closure detail is recorded.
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
 ('00000000-0000-0000-0000-0000000e0c01', 'pc-ceo@gss.test', now(), '{"full_name":"PC CEO"}'),
 ('00000000-0000-0000-0000-0000000e0c02', 'pc-fit@gss.test', now(), '{"full_name":"PC Fitter"}');
update profiles set status = 'active' where email like 'pc-%@gss.test';
update profiles set role = 'admin' where email = 'pc-ceo@gss.test';

-- A non-subsidy home project with the standard 23 milestones, one payment and a field job card
insert into projects (id, name, customer_name, status, subsidy_job) values
 ('e0000000-0000-0000-0000-0000000000a1', 'Closure test', 'Closure Customer', 'in_progress', false);
insert into project_stage_history (project_id, stage_code, stage_name, phase, sort_order, is_subsidy, status)
  select 'e0000000-0000-0000-0000-0000000000a1', t.stage_code, t.stage_name, t.phase, t.sort_order, t.is_subsidy, 'pending' from project_stage_template() t;
insert into project_payments (id, project_id, milestone_name, amount, status) values
 ('e0000000-0000-0000-0000-0000000000b1', 'e0000000-0000-0000-0000-0000000000a1', 'Full payment', 200000, 'pending');
insert into project_employees (project_id, employee_id) values ('e0000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000e0c02');
select pg_temp.ok((select count(*) = 1 and bool_and(status = 'active') from job_cards where project_id = 'e0000000-0000-0000-0000-0000000000a1'), 'team job card open');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
-- Updates any time, in any order (the screen saves milestones and project together)
update project_stage_history set status = 'in_progress', planned_date = current_date + 5, notes = 'Ordered from supplier'
 where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'material_procurement';
update project_stage_history set status = 'completed' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'handover';
update projects set target_commissioning = current_date + 40, notes = 'Customer prefers mornings' where id = 'e0000000-0000-0000-0000-0000000000a1';
-- Closing now is refused, with the list of what is missing
select pg_temp.fails($f$update projects set status = 'completed' where id = 'e0000000-0000-0000-0000-0000000000a1'$f$, 'close with everything missing');
commit;
select pg_temp.ok((select actual_date is not null from project_stage_history where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'handover'), 'a milestone done out of order gets its date');

do $f$
declare m text[] := project_closure_missing('e0000000-0000-0000-0000-0000000000a1');
begin
  if not ('Customer mobile number' = any(m) and 'Site address' = any(m) and 'System capacity (kWp)' = any(m) and 'Start date' = any(m)
          and 'Milestone not done: Order confirmed, advance received' = any(m) and 'Commissioning checklist completed' = any(m)
          and 'Payment still due: ₹2,00,000' = any(m)) then
    raise exception 'FAILED: missing list %', m;
  end if;
  -- service life and end of life never hold up closure; subsidy steps on a non-subsidy job need no reason
  if exists (select 1 from unnest(m) x where x like '%First maintenance%' or x like '%Decommissioning%' or x like '%Maintenance contract%') then raise exception 'FAILED: after-handover steps listed %', m; end if;
end $f$;

-- Fill everything in
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
update projects set customer_mobile = '+91 90000 77777', site_address = 'Lawspet, Puducherry', capacity_kwp = 3.3, start_date = current_date - 60
 where id = 'e0000000-0000-0000-0000-0000000000a1';
update project_stage_history set status = 'completed'
 where project_id = 'e0000000-0000-0000-0000-0000000000a1' and not is_subsidy and stage_code not in ('commissioning', 'first_service', 'maintenance_contract', 'end_of_life');
update project_stage_history set status = 'skipped' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and is_subsidy;
-- a core step marked Not applicable needs a reason
update project_stage_history set status = 'skipped', notes = null where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'warranty_registration';
commit;
select pg_temp.ok((select 'Reason in the notes for "Not applicable": Panel & inverter warranties registered with manufacturers' = any(project_closure_missing('e0000000-0000-0000-0000-0000000000a1'))), 'Not applicable needs a reason');
select pg_temp.ok((select not exists (select 1 from unnest(project_closure_missing('e0000000-0000-0000-0000-0000000000a1')) x where x like '%Subsidy%' or x like '%subsidy credited%')), 'subsidy steps Not applicable on a non-subsidy job need no reason');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
update project_stage_history set notes = 'Customer registered the warranties online himself' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'warranty_registration';
-- commissioning certificate still needs the checklist (existing rule)
select pg_temp.fails($f$update project_stage_history set status = 'completed' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'commissioning'$f$, 'certificate before the checklist');
commit;
insert into commissioning_reports (project_id, completed_at) values ('e0000000-0000-0000-0000-0000000000a1', now());
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
update project_stage_history set status = 'completed' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'commissioning';
select pg_temp.fails($f$update projects set status = 'completed' where id = 'e0000000-0000-0000-0000-0000000000a1'$f$, 'close with money still due');
commit;
select pg_temp.ok(project_closure_missing('e0000000-0000-0000-0000-0000000000a1') = array['Payment still due: ₹2,00,000'], 'only the payment is left');

-- Part paid, then the rest waived
update project_payments set status = 'partial', amount_received = 150000 where id = 'e0000000-0000-0000-0000-0000000000b1';
select pg_temp.ok(project_closure_missing('e0000000-0000-0000-0000-0000000000a1') = array['Payment still due: ₹50,000'], 'balance shown');
update project_payments set status = 'waived' where id = 'e0000000-0000-0000-0000-0000000000b1';
select pg_temp.ok(cardinality(project_closure_missing('e0000000-0000-0000-0000-0000000000a1')) = 0, 'ready to close');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
update projects set status = 'completed' where id = 'e0000000-0000-0000-0000-0000000000a1';
commit;
select pg_temp.ok((select status = 'completed' and actual_completion = (now() at time zone 'Asia/Kolkata')::date from projects where id = 'e0000000-0000-0000-0000-0000000000a1'), 'closed, completion date recorded');
select pg_temp.ok((select bool_and(status = 'completed') from job_cards where project_id = 'e0000000-0000-0000-0000-0000000000a1'), 'team job cards closed');
select pg_temp.ok(exists (select 1 from audit_log where action_type = 'project_closed' and target_id = 'e0000000-0000-0000-0000-0000000000a1'), 'closure recorded');

-- After closing: service-life milestones are still updated; the project can be reopened and closed again
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c01');
update project_stage_history set status = 'completed', notes = 'Cleaned, torque checked' where project_id = 'e0000000-0000-0000-0000-0000000000a1' and stage_code = 'first_service';
update projects set status = 'in_progress' where id = 'e0000000-0000-0000-0000-0000000000a1';
update projects set notes = 'Reopened to correct the address' where id = 'e0000000-0000-0000-0000-0000000000a1';
update projects set status = 'completed' where id = 'e0000000-0000-0000-0000-0000000000a1';
commit;
select pg_temp.ok((select status = 'completed' from projects where id = 'e0000000-0000-0000-0000-0000000000a1'), 'reopened and closed again');

-- Others cannot read the checklist of a project they are not on
insert into auth.users (id, email, invited_at, raw_user_meta_data) values ('00000000-0000-0000-0000-0000000e0c03', 'pc-out@gss.test', now(), '{"full_name":"PC Outsider"}');
update profiles set status = 'active' where email = 'pc-out@gss.test';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e0c03');
select pg_temp.fails($f$select project_closure_missing('e0000000-0000-0000-0000-0000000000a1')$f$, 'outsider reads the closure list');
commit;

select 'ALL JOB CARD CLOSURE CHECKS PASSED';

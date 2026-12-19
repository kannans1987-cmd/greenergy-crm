-- Daily progress reports: who must write one, today/yesterday only, review OK / send back, privacy, day and month views.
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

-- the designation rule
select pg_temp.ok(dpr_auto('employee', null, 'Office Assistant'), 'office assistant');
select pg_temp.ok(dpr_auto('employee', null, 'Sr. Manager'), 'sr manager');
select pg_temp.ok(dpr_auto('employee', null, 'Junior Admin Manager'), 'junior admin manager');
select pg_temp.ok(dpr_auto('employee', null, 'Project Manager'), 'project manager');
select pg_temp.ok(dpr_auto('employee', 'junior', null), 'jr level');
select pg_temp.ok(not dpr_auto('employee', null, 'Solar Technician'), 'technician not');
select pg_temp.ok(not dpr_auto('employee', null, 'Accountant'), 'accountant not');
select pg_temp.ok(not dpr_auto('employee', 'bdm', 'Business Development Manager'), 'bdm not');
select pg_temp.ok(not dpr_auto('admin', null, 'Office Assistant'), 'ceo not');
select pg_temp.ok(dpr_auto('task_manager', null, null), 'admin manager');

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000d901', 'dp-ceo@gss.test', now(), '{"full_name":"DP CEO"}'),
 ('00000000-0000-0000-0000-00000000d902', 'dp-pm@gss.test',  now(), '{"full_name":"DP PM"}'),
 ('00000000-0000-0000-0000-00000000d903', 'dp-oa@gss.test',  now(), '{"full_name":"DP Office"}'),
 ('00000000-0000-0000-0000-00000000d904', 'dp-t@gss.test',   now(), '{"full_name":"DP Tech"}'),
 ('00000000-0000-0000-0000-00000000d905', 'dp-sr@gss.test',  now(), '{"full_name":"DP Senior"}'),
 ('00000000-0000-0000-0000-00000000d906', 'dp-ac@gss.test',  now(), '{"full_name":"DP Accounts"}');
update profiles set status = 'active' where email like 'dp-%@gss.test';
update profiles set role = 'admin' where email = 'dp-ceo@gss.test';
update profiles set allocation_level = 'project' where email = 'dp-pm@gss.test';
update profiles set allocation_level = 'senior' where email = 'dp-sr@gss.test';
update profiles set designation = 'Office Assistant' where email = 'dp-oa@gss.test';
update profiles set designation = 'Solar Technician' where email = 'dp-t@gss.test';
update profiles set designation = 'Accountant', dpr_required = true where email = 'dp-ac@gss.test';
select pg_temp.ok(dpr_needed('00000000-0000-0000-0000-00000000d906'), 'CEO switched on for accountant');

-- PM writes today's report
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d902');
select pg_temp.fails($f$insert into daily_reports (employee_id, report_date, work_done, plan_tomorrow) values (auth.uid(), ist_today(), 'x', 'y')$f$, 'direct insert');
select pg_temp.fails($f$select submit_daily_report(ist_today(), 'short', null, null, 'plan', null)$f$, 'too short');
select pg_temp.fails($f$select submit_daily_report(ist_today(), 'Visited two sites and checked panels', null, null, '', null)$f$, 'no plan');
select pg_temp.fails($f$select submit_daily_report(ist_today() + 1, 'Visited two sites and checked panels', null, null, 'Install', null)$f$, 'tomorrow');
select pg_temp.fails($f$select submit_daily_report(ist_today() - 2, 'Visited two sites and checked panels', null, null, 'Install', null)$f$, 'two days ago');
select submit_daily_report(ist_today(), 'Visited two sites and checked panels', '  ', 'Inverter late', 'Install at site', null);
select pg_temp.ok((select followups is null and issues = 'Inverter late' from daily_reports where employee_id = auth.uid()), 'blank boxes stored as empty');
select submit_daily_report(ist_today(), 'Visited two sites and checked all panels', null, 'Inverter late', 'Install at site', null);
select pg_temp.ok((select count(*) = 1 from daily_reports where employee_id = auth.uid()), 'edit keeps one report a day');
select submit_daily_report(ist_today() - 1, 'Yesterday: met supplier and placed order', null, null, 'Follow up order', null);
select pg_temp.fails($f$select review_daily_report((select id from daily_reports where report_date = ist_today() limit 1), 'ok', null)$f$, 'PM cannot review');
select pg_temp.fails($f$select dpr_day(ist_today())$f$, 'PM cannot see the team list');
select pg_temp.fails($f$update profiles set dpr_required = false where id = auth.uid()$f$, 'cannot switch myself off');
commit;

-- technician: not required; office assistant: required, cannot see the PM's report
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d904');
select pg_temp.fails($f$select submit_daily_report(ist_today(), 'Installed panels at the site today', null, null, 'More', null)$f$, 'technician not switched on');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d903');
select submit_daily_report(ist_today(), 'Filed subsidy papers and answered calls', '3 customer calls', null, 'Bank visit', 'Need a printer');
select pg_temp.ok((select count(*) = 1 from daily_reports), 'office assistant sees only her own');
commit;

-- Sr Admin Manager reviews; cannot review own
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d905');
select submit_daily_report(ist_today(), 'Checked all quotations and approvals', null, null, 'Team meeting', null);
select pg_temp.ok((select count(*) = 4 from daily_reports), 'senior sees all reports');
select pg_temp.fails($f$select review_daily_report((select id from daily_reports where employee_id = auth.uid()), 'ok', null)$f$, 'own report');
select pg_temp.fails($f$select review_daily_report((select id from daily_reports where employee_id = '00000000-0000-0000-0000-00000000d902' and report_date = ist_today()), 'redo', ' ')$f$, 'send back needs a note');
select review_daily_report((select id from daily_reports where employee_id = '00000000-0000-0000-0000-00000000d902' and report_date = ist_today()), 'redo', 'Name the sites');
commit;
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000d902' and type = 'daily_report' and message like '%Name the sites%'), 'PM alerted');

-- PM corrects: review cleared; then CEO marks OK: locked
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d902');
select submit_daily_report(ist_today(), 'Visited Site A and Site B and checked all panels', null, 'Inverter late', 'Install at site', null);
select pg_temp.ok((select review_status is null and review_note is null from daily_reports where employee_id = auth.uid() and report_date = ist_today()), 'correction clears send back');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d901');
select review_daily_report((select id from daily_reports where employee_id = '00000000-0000-0000-0000-00000000d902' and report_date = ist_today()), 'ok', null);
select pg_temp.ok((select count(*) from dpr_day(ist_today()) where report_id is not null) = 3, 'day view: three in today');
select pg_temp.ok((select count(*) from dpr_day(ist_today()) where full_name = 'DP Accounts' and report_id is null) = 1, 'day view: accountant missing');
select pg_temp.ok(not exists (select 1 from dpr_day(ist_today()) where full_name in ('DP Tech', 'DP CEO')), 'day view: technician and CEO not listed');
select pg_temp.ok((select count(*) from dpr_month(ist_today())) = 4, 'month view: four people');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d902');
select pg_temp.fails($f$select submit_daily_report(ist_today(), 'Trying to change after the review', null, null, 'Plan', null)$f$, 'locked after OK');
commit;

-- on approved full-day leave: not counted as missing
insert into leaves (employee_id, type, from_date, to_date, status, reason) values ('00000000-0000-0000-0000-00000000d906', 'sick', ist_today(), ist_today(), 'approved', 'Fever and cold');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d901');
select pg_temp.ok((select on_leave from dpr_day(ist_today()) where full_name = 'DP Accounts'), 'leave shown');
commit;

-- CEO chooses reviewers: the office assistant reviews, the Sr Admin Manager no longer does
update profiles set dpr_reviews = true where email = 'dp-oa@gss.test';
update profiles set dpr_reviews = false where email = 'dp-sr@gss.test';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d903');
select pg_temp.ok((select count(*) >= 3 from dpr_day(ist_today())), 'ticked office assistant sees the team');
select pg_temp.ok((select count(*) >= 4 from daily_reports), 'ticked reviewer reads all reports');
select pg_temp.fails($f$update profiles set dpr_reviews = false where id = auth.uid()$f$, 'cannot change own reviewer tick');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d905');
select pg_temp.fails($f$select dpr_day(ist_today())$f$, 'unticked senior cannot see the team');
select pg_temp.ok((select count(*) = 1 from daily_reports), 'unticked senior sees only own report');
commit;
update profiles set dpr_reviews = false where email = 'dp-ceo@gss.test';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000d901');
select pg_temp.ok((select count(*) >= 3 from dpr_day(ist_today())), 'CEO always reviews');
commit;

select 'ALL DPR CHECKS PASSED';

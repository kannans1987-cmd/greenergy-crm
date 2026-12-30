-- Accounts Manager: role from designation, own checklist, no manager rights, leave goes to the CEO.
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

select pg_temp.ok(work_role_auto('employee', null, 'Accounts Manager') = 'accounts_manager', 'accounts manager');
select pg_temp.ok(work_role_auto('employee', null, 'Sr Admin cum Accounts Manager') = 'sr_admin', 'Sr Admin cum Accounts stays Sr');
select pg_temp.ok(work_role_auto('employee', null, 'Senior Accounts Manager') = 'sr_admin', 'Senior Accounts stays Sr');
select pg_temp.ok(work_role_auto('employee', null, 'Accountant') is null, 'accountant none');
select pg_temp.ok(work_role_auto('employee', null, 'Office Assistant') = 'office_assistant', 'OA unchanged');
select pg_temp.ok(work_role_auto('employee', 'project', null) = 'project_manager', 'PM unchanged');
select pg_temp.ok(dpr_auto('employee', null, 'Accounts Manager') and not dpr_auto('employee', null, 'Accountant'), 'daily report');
select pg_temp.ok((select count(*) from role_items where role_key = 'accounts_manager' and kind = 'duty') = 13, '13 duties');
select pg_temp.ok((select count(*) from role_items where role_key = 'accounts_manager' and kind = 'check') = 17, '17 checks');

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000a101', 'am-ceo@gss.test', now(), '{"full_name":"AM CEO"}'),
 ('00000000-0000-0000-0000-00000000a102', 'am-am@gss.test',  now(), '{"full_name":"AM Accounts"}'),
 ('00000000-0000-0000-0000-00000000a103', 'am-t@gss.test',   now(), '{"full_name":"AM Tech"}');
update profiles set status = 'active' where email like 'am-%@gss.test';
update profiles set role = 'admin' where email = 'am-ceo@gss.test';
-- as the server does it: a Sr Admin Manager who becomes Accounts Manager
update profiles set allocation_level = 'senior', designation = 'Sr Admin Manager', dpr_reviews = true where email = 'am-am@gss.test';
select pg_temp.ok(not leave_goes_to_ceo('00000000-0000-0000-0000-00000000a103'), 'with a Sr, leave goes to the Sr first');
update profiles set role = 'employee', allocation_level = null, designation = 'Accounts Manager', dpr_reviews = null, invoice_access = true where email = 'am-am@gss.test';
select pg_temp.ok(leave_goes_to_ceo('00000000-0000-0000-0000-00000000a103'), 'without a Sr, leave goes straight to the CEO');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a102');
select pg_temp.ok(my_role_work() ->> 'work_role' = 'accounts_manager', 'my role');
select pg_temp.ok(jsonb_array_length(my_role_work() -> 'checks') = 17, 'my checks');
select pg_temp.ok(not leave_reviewer(), 'no leave approval');
select pg_temp.ok(not dpr_reviewer(), 'does not review daily reports');
select pg_temp.ok(not rw_viewer() and not rw_can_review('sr_admin'), 'does not review checklists');
select pg_temp.ok(can_invoice(), 'can invoice');
select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'am.c01'), 'status', 'done', 'proof', 'Closing cash 1200, V-14')));
select pg_temp.fails($f$select set_work_role(auth.uid(), 'sr_admin')$f$, 'cannot change own role');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a101');
select pg_temp.ok(rw_can_review('ceo') and rw_can_review('ceo_super'), 'CEO reviews');
select review_role_check((select id from role_checks where employee_id = '00000000-0000-0000-0000-00000000a102'), 'ok', null);
select set_work_role('00000000-0000-0000-0000-00000000a103', 'accounts_manager');
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000a103') = 'accounts_manager', 'CEO can set it by hand');
select save_role_item((select id from role_items where seed_key = 'am.c05'), 'accounts_manager', 'check', 'E-way bills checked', 'Numbers', 'ceo', 'daily', null, 5, false);
commit;
\echo ALL ACCOUNTS MANAGER CHECKS PASSED

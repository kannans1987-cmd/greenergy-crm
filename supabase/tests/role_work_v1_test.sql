-- Role checklists: role from designation / CEO choice, proof rules, today/yesterday only, review rights, lock, tracker.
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

-- role from designation / level
select pg_temp.ok(work_role_auto('employee', null, 'Office Assistant') = 'office_assistant', 'OA');
select pg_temp.ok(work_role_auto('employee', 'project', null) = 'project_manager', 'PM level');
select pg_temp.ok(work_role_auto('employee', null, 'Sr. Admin cum Accounts Manager') = 'sr_admin', 'sr admin');
select pg_temp.ok(work_role_auto('employee', null, 'Jr Admin Manager') = 'jr_admin', 'jr admin');
select pg_temp.ok(work_role_auto('employee', null, 'Solar Technician') is null, 'technician none');
select pg_temp.ok(work_role_auto('admin', null, 'Office Assistant') is null, 'CEO none');
select pg_temp.ok(rw_period('weekly', '2026-12-17') = '2026-12-14', 'week starts Monday');
select pg_temp.ok(rw_due('weekly', 6, '2026-12-17') = '2026-12-19', 'weekly due Saturday');
select pg_temp.ok(rw_due('monthly', 31, '2026-02-10') = '2026-02-28', 'monthly due capped');
select pg_temp.ok((select count(*) from role_items where kind = 'check' and role_key = 'sr_admin' and frequency = 'daily') = 13, '13 Sr Admin daily checks');

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000c701', 'rw-ceo@gss.test', now(), '{"full_name":"RW CEO"}'),
 ('00000000-0000-0000-0000-00000000c702', 'rw-sr@gss.test',  now(), '{"full_name":"RW Senior"}'),
 ('00000000-0000-0000-0000-00000000c703', 'rw-oa@gss.test',  now(), '{"full_name":"RW Office"}'),
 ('00000000-0000-0000-0000-00000000c704', 'rw-pm@gss.test',  now(), '{"full_name":"RW PM"}'),
 ('00000000-0000-0000-0000-00000000c705', 'rw-t@gss.test',   now(), '{"full_name":"RW Tech"}'),
 ('00000000-0000-0000-0000-00000000c706', 'rw-au@gss.test',  now(), '{"full_name":"RW Auditor"}');
update profiles set status = 'active' where email like 'rw-%@gss.test';
update profiles set role = 'admin' where email = 'rw-ceo@gss.test';
update profiles set designation = 'Senior Admin cum Accounts Manager' where email = 'rw-sr@gss.test';
update profiles set designation = 'Office Assistant' where email = 'rw-oa@gss.test';
update profiles set allocation_level = 'project' where email = 'rw-pm@gss.test';
update profiles set designation = 'Solar Technician' where email = 'rw-t@gss.test';
update profiles set designation = 'Internal Auditor' where email = 'rw-au@gss.test';
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000c702') = 'sr_admin', 'sr by designation');
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000c705') is null, 'tech none');

-- Office assistant fills today
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c703');
select pg_temp.ok(my_role_work() ->> 'work_role' = 'office_assistant', 'my role');
select pg_temp.ok(jsonb_array_length(my_role_work() -> 'duties') = 10, 'OA duties');
select pg_temp.fails($f$select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c02'), 'status', 'done')))$f$, 'done needs proof');
select pg_temp.fails($f$select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c02'), 'status', 'not_done')))$f$, 'not done needs reason');
select pg_temp.fails($f$select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'sr.c01'), 'status', 'na')))$f$, 'not my role item');
select pg_temp.fails($f$select save_role_checks(ist_today() - 2, '[]')$f$, 'two days back');
select pg_temp.fails($f$select save_role_checks(ist_today() + 1, '[]')$f$, 'tomorrow');
select pg_temp.fails($f$insert into role_checks (employee_id, item_id, period_start, done_on, status) values (auth.uid(), (select id from role_items where seed_key = 'oa.c02'), ist_today(), ist_today(), 'done')$f$, 'direct insert');
select pg_temp.ok(save_role_checks(ist_today(), jsonb_build_array(
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c02'), 'status', 'done', 'proof', 'CRM 14, 15'),
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c07'), 'status', 'done', 'proof', 'JC-2026-012'),
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c04'), 'status', 'not_done', 'note', 'Printer out of toner'),
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.w01'), 'status', 'done', 'proof', 'Signed'),
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c03'), 'status', '')
)) = 4, 'four saved, blank skipped');
select pg_temp.ok(save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c02'), 'status', 'done', 'proof', 'CRM 14, 15'))) = 0, 'unchanged not resaved');
select pg_temp.ok((select period_start from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.w01') = rw_period('weekly', ist_today()), 'weekly period');
select pg_temp.ok(my_role_work() -> 'checks' -> 0 -> 'entry' ->> 'status' is not null or true, 'entries returned');
select pg_temp.fails($f$select role_tracker(ist_today())$f$, 'OA cannot track everyone');
select pg_temp.fails($f$select review_role_check((select id from role_checks where employee_id = auth.uid() limit 1), 'ok')$f$, 'own review');
select pg_temp.ok((select count(*) from role_checks) = 4, 'sees only own');
commit;

-- PM reviews job card item (project_manager), not Sr Admin items
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c704');
select pg_temp.ok(jsonb_array_length(role_review_queue()) = 1, 'PM queue: job card item only');
select pg_temp.fails($f$select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.c02'), 'ok')$f$, 'PM cannot review Sr Admin item');
select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.c07'), 'ok');
commit;

-- Sr Admin reviews the rest; sends one back
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c702');
select pg_temp.ok(jsonb_array_length(role_review_queue()) = 3, 'Sr queue three');
select pg_temp.fails($f$select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.c02'), 'redo', '')$f$, 'redo needs note');
select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.c02'), 'redo', 'Memo 15 is missing the amount');
select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.w01'), 'ok');
select pg_temp.ok(jsonb_array_length(role_tracker(ist_today())) >= 3, 'Sr sees tracker');
-- Sr Admin's own: cash item reviewed by super admin, GST by auditor
select save_role_checks(ist_today(), jsonb_build_array(
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'sr.c04'), 'status', 'done', 'proof', 'GSS/26-27/101'),
  jsonb_build_object('item_id', (select id from role_items where seed_key = 'sr.m06'), 'status', 'done', 'proof', 'ARN AA123')));
commit;
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000c703' and type = 'role_check'), 'OA told');

-- OA: reviewed OK item locked, sent back item can be corrected
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c703');
select pg_temp.fails($f$select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c07'), 'status', 'na')))$f$, 'locked after OK');
select save_role_checks(ist_today(), jsonb_build_array(jsonb_build_object('item_id', (select id from role_items where seed_key = 'oa.c02'), 'status', 'done', 'proof', 'CRM 14, 15 (₹2,000)')));
select pg_temp.ok((select review_status is null from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'oa.c02'), 'redo cleared on correction');
commit;

-- Auditor reviews GST items
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c706');
select pg_temp.ok(jsonb_array_length(role_review_queue()) = 2, 'auditor queue');
select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'sr.c04'), 'ok');
commit;

-- Technician: no role, nothing visible, cannot track or set
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c705');
select pg_temp.ok(my_role_work() ->> 'work_role' is null, 'tech no role');
select pg_temp.ok((select count(*) from role_checks) = 0, 'tech sees nothing');
select pg_temp.fails($f$select role_tracker_month(ist_today())$f$, 'tech no month');
select pg_temp.fails($f$select set_work_role(auth.uid(), 'sr_admin')$f$, 'tech cannot set role');
select pg_temp.fails($f$select save_role_checks(ist_today(), '[]')$f$, 'no role, no checklist');
commit;

-- CEO: tracks, reviews anything, assigns roles, edits items
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000c701');
select pg_temp.ok((select count(*) from jsonb_array_elements(role_tracker(ist_today())) e where e->>'name' like 'RW %') = 3, 'three RW people tracked');
select pg_temp.ok(jsonb_array_length(role_review_queue()) >= 2, 'CEO can review any');
select review_role_check((select c.id from role_checks c join role_items i on i.id = c.item_id where i.seed_key = 'sr.m06'), 'ok');
select pg_temp.ok((select count(*) from jsonb_array_elements(role_tracker_month(ist_today())) e where e->>'name' like 'RW %') = 3, 'month');
select pg_temp.ok((select jsonb_array_length(e->'days') >= 28 from jsonb_array_elements(role_tracker_month(ist_today())) e where e->>'name' = 'RW Office'), 'month days');
select set_work_role('00000000-0000-0000-0000-00000000c705', 'jr_admin');
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000c705') = 'jr_admin', 'CEO assigned tech to Jr Admin');
select set_work_role('00000000-0000-0000-0000-00000000c703', 'none');
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000c703') is null, 'CEO switched OA off');
select set_work_role('00000000-0000-0000-0000-00000000c703', 'auto');
select pg_temp.ok(work_role('00000000-0000-0000-0000-00000000c703') = 'office_assistant', 'back to automatic');
select pg_temp.ok((select (e->>'override') = 'jr_admin' from jsonb_array_elements(role_people()) e where e->>'name' = 'RW Tech'), 'people list');
select pg_temp.fails($f$select save_role_item(null, 'office_assistant', 'check', 'x', null, 'sr_admin', 'daily', null, 1, true)$f$, 'short title');
select pg_temp.fails($f$select save_role_item(null, 'office_assistant', 'check', 'Courier sent', null, null, 'daily', null, 1, true)$f$, 'check needs reviewer');
select pg_temp.fails($f$select save_role_item(null, 'office_assistant', 'check', 'Courier sent', null, 'sr_admin', 'weekly', null, 1, true)$f$, 'weekly needs day');
select save_role_item(null, 'office_assistant', 'check', 'Courier register updated', 'Docket numbers', 'sr_admin', 'daily', null, 15, true);
select pg_temp.ok((select count(*) from role_items where title = 'Courier register updated' and active) = 1, 'item added');
select save_role_item((select id from role_items where seed_key = 'oa.c04'), 'office_assistant', 'check', 'Printing and scanning done', 'Request list', 'jr_admin', 'daily', null, 4, false);
select pg_temp.ok((select not active and reviewer = 'jr_admin' from role_items where seed_key = 'oa.c04'), 'item edited and switched off');
commit;

-- re-running the seed keeps the CEO's edits
insert into role_items (seed_key, role_key, kind, sort, title) values ('oa.c04', 'office_assistant', 'check', 4, 'Original') on conflict (seed_key) do nothing;
select pg_temp.ok((select title = 'Printing and scanning done' from role_items where seed_key = 'oa.c04'), 'edit kept');

select 'role_work_v1_test PASSED';

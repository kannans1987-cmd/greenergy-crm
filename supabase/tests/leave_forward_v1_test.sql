-- Leave and permission: Sr Admin Manager receives and forwards to the CEO; the CEO's decision goes back to the Sr.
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
create or replace function pg_temp.d(n int) returns date language sql as $f$ select (now() at time zone 'Asia/Kolkata')::date + n $f$;
create or replace function pg_temp.n(u text, t text) returns int language sql as $f$
  select count(*)::int from notifications where user_id = u::uuid and title like t $f$;

update business_settings set data = data || '{"week_off": [], "permissions_per_month": 0}' where key = 'leave';

-- f01 CEO · f02 Sr Admin Manager (Kalyanaraman) · f03 staff · f04 staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f0e01', 'lf-ceo@gss.test', now(), '{"full_name":"LF CEO"}'),
 ('00000000-0000-0000-0000-0000000f0e02', 'lf-sr@gss.test',  now(), '{"full_name":"LF Kalyanaraman"}'),
 ('00000000-0000-0000-0000-0000000f0e03', 'lf-a@gss.test',   now(), '{"full_name":"LF Deviga"}'),
 ('00000000-0000-0000-0000-0000000f0e04', 'lf-b@gss.test',   now(), '{"full_name":"LF Selvam"}');
update profiles set status = 'active', created_at = now() - interval '60 days' where email like 'lf-%@gss.test';
update profiles set role = 'admin' where email = 'lf-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'lf-sr@gss.test';

-- Staff apply: a permission and a leave → only the Sr Admin Manager is asked
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e03');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(2), pg_temp.d(2), '16:30', '17:30', 'Child school meeting');
insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'casual', pg_temp.d(8), pg_temp.d(8), 'Family function in Chennai');
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'Permission request: check and forward to the CEO') = 1, 'Sr receives the permission');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'Leave request: check and forward to the CEO') = 1, 'Sr receives the leave');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e01', '%') = 0, 'CEO not asked yet');

-- Sr cannot give the final approval of a permission any more: forwards both
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e02');
select pg_temp.fails($$update leaves set status = 'approved' where type = 'permission' and employee_id = '00000000-0000-0000-0000-0000000f0e03'$$, 'Sr final-approves a permission');
update leaves set status = 'sr_approved', sr_note = 'OK, work covered' where employee_id = '00000000-0000-0000-0000-0000000f0e03';
select pg_temp.fails($$update leaves set status = 'rejected', sr_note = 'changed my mind' where type = 'permission' and employee_id = '00000000-0000-0000-0000-0000000f0e03'$$, 'Sr acts again after forwarding');
commit;
select pg_temp.ok((select count(*) = 2 from leaves where employee_id = '00000000-0000-0000-0000-0000000f0e03' and status = 'sr_approved' and sr_by = '00000000-0000-0000-0000-0000000f0e02'), 'both forwarded');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e01', 'Permission for your final approval') = 1
              and pg_temp.n('00000000-0000-0000-0000-0000000f0e01', 'Leave for your final approval') = 1, 'CEO asked for the final approval');
select pg_temp.ok((select message like '%forwarded by LF Kalyanaraman (OK, work covered)%' from notifications
                    where user_id = '00000000-0000-0000-0000-0000000f0e01' and title = 'Permission for your final approval'), 'CEO sees who forwarded it');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e03', '% forwarded to the CEO') = 2, 'staff told it is with the CEO');

-- CEO approves the permission, rejects the leave → the Sr Admin Manager is told both
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e01');
update leaves set status = 'approved' where type = 'permission' and employee_id = '00000000-0000-0000-0000-0000000f0e03';
update leaves set status = 'rejected', ceo_note = 'Site commissioning that week' where type = 'casual' and employee_id = '00000000-0000-0000-0000-0000000f0e03';
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'CEO approved: LF Deviga''s permission') = 1, 'Sr told: approved');
select pg_temp.ok((select message like '%CEO: Site commissioning that week' from notifications
                    where user_id = '00000000-0000-0000-0000-0000000f0e02' and title = 'CEO rejected: LF Deviga''s leave'), 'Sr told: rejected, with the reason');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e03', 'Leave rejected by the CEO') = 1, 'staff told');

-- CEO approves a permission straight away (same-day) → Sr still told
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e04');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(1), pg_temp.d(1), '10:00', '10:45', 'Bank work for loan');
insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'casual', pg_temp.d(9), pg_temp.d(9), 'Temple visit with family');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e01');
update leaves set status = 'approved' where type = 'permission' and employee_id = '00000000-0000-0000-0000-0000000f0e04';
select pg_temp.fails($$update leaves set status = 'approved' where type = 'casual' and employee_id = '00000000-0000-0000-0000-0000000f0e04'$$, 'CEO approves a leave before the Sr');
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'CEO approved: LF Selvam''s permission') = 1, 'Sr told about a direct CEO approval');

-- Withdrawn while with the Sr → Sr told
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e04');
update leaves set status = 'cancelled' where type = 'casual' and employee_id = '00000000-0000-0000-0000-0000000f0e04';
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'Leave withdrawn') = 1, 'Sr told about the withdrawal');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e01', 'Leave withdrawn') = 0, 'CEO not bothered');

-- The Sr Admin Manager's own request goes straight to the CEO, and the decision comes back to him once
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e02');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(3), pg_temp.d(3), '10:00', '11:00', 'Hospital visit for mother');
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e01', 'Permission for your approval') = 1, 'Sr''s own permission goes to the CEO');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e01');
update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000f0e02';
commit;
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'Permission approved by the CEO') = 1
              and pg_temp.n('00000000-0000-0000-0000-0000000f0e02', 'CEO approved: LF Kalyanaraman%') = 0, 'told once, as the applicant');

-- He can follow team leave and attendance
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f0e02');
select pg_temp.ok((select count(*) >= 5 from leaves), 'Sr reads every request');
select pg_temp.ok(can_view_team_attendance(), 'Sr sees Team attendance');
commit;

select 'ALL LEAVE FORWARD CHECKS PASSED';

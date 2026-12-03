-- Permission (≤ 1 hour, one approval) and half-day leave; late marks and Team attendance respect them.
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

update business_settings set data = data || '{"week_off": []}' where key = 'leave';

-- s01 CEO · s02 Sr Admin Manager · s03 staff A · s04 staff B · s05 Jr Admin Manager
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000d5e01', 'ls-ceo@gss.test', now(), '{"full_name":"LS CEO"}'),
 ('00000000-0000-0000-0000-0000000d5e02', 'ls-sr@gss.test',  now(), '{"full_name":"LS Senior"}'),
 ('00000000-0000-0000-0000-0000000d5e03', 'ls-a@gss.test',   now(), '{"full_name":"LS A"}'),
 ('00000000-0000-0000-0000-0000000d5e04', 'ls-b@gss.test',   now(), '{"full_name":"LS B"}'),
 ('00000000-0000-0000-0000-0000000d5e05', 'ls-jr@gss.test',  now(), '{"full_name":"LS Junior"}');
update profiles set status = 'active', created_at = now() - interval '60 days' where email like 'ls-%@gss.test';
update profiles set role = 'admin' where email = 'ls-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'ls-sr@gss.test';
update profiles set allocation_level = 'junior' where email = 'ls-jr@gss.test';

-- ═══ Permission ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e03');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason)
  values (auth.uid(), 'permission', pg_temp.d(3), pg_temp.d(3), '09:40', '10:40', 'Bank work for home loan');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(4), pg_temp.d(4), '11:00', '12:30', 'Too long a permission')$f$, 'more than 60 minutes');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(-1), pg_temp.d(-1), '11:00', '11:30', 'Yesterday afternoon')$f$, 'permission in the past');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(4), pg_temp.d(4), '07:00', '08:00', 'Before office opens')$f$, 'outside office hours');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(3), pg_temp.d(3), '10:00', '10:30', 'Overlapping permission')$f$, 'overlapping permission');
commit;
select pg_temp.ok((select duration = 'permission' and days = 0 and paid_days = 0 and lop_days = 0 and status = 'pending'
  from leaves where employee_id = '00000000-0000-0000-0000-0000000d5e03' and type = 'permission'), 'permission is not leave or loss of pay');
select pg_temp.ok(exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-0000000d5e02' and title like 'Permission request%'), 'Sr Admin Manager told');

-- The Sr Admin Manager forwards it; the CEO approves (leave_forward_v1.sql)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e02');
select pg_temp.fails($f$update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000d5e03' and type = 'permission'$f$, 'Sr gives the final approval for a permission');
update leaves set status = 'sr_approved' where employee_id = '00000000-0000-0000-0000-0000000d5e03' and type = 'permission';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e01');
update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000d5e03' and type = 'permission';
commit;
select pg_temp.ok((select status = 'approved' and approved_by = '00000000-0000-0000-0000-0000000d5e01'
  from leaves where employee_id = '00000000-0000-0000-0000-0000000d5e03' and type = 'permission'), 'CEO gives the final approval');
select pg_temp.ok(exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-0000000d5e03' and title = 'Permission approved by the CEO'), 'staff told');

-- Monthly limit (2 by default): a second one is fine, a third in the same month is refused
update business_settings set data = data || '{"permissions_per_month": 2}' where key = 'leave';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e04');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', date_trunc('month', pg_temp.d(40))::date + 1, date_trunc('month', pg_temp.d(40))::date + 1, '15:00', '16:00', 'Child school meeting');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', date_trunc('month', pg_temp.d(40))::date + 2, date_trunc('month', pg_temp.d(40))::date + 2, '15:00', '16:00', 'Child school meeting again');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', date_trunc('month', pg_temp.d(40))::date + 3, date_trunc('month', pg_temp.d(40))::date + 3, '15:00', '16:00', 'Third this month')$f$, 'third permission in a month');
commit;

-- ═══ Half day ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e04');
insert into leaves (employee_id, type, duration, half_session, from_date, to_date, reason)
  values (auth.uid(), 'casual', 'half', 'first', pg_temp.d(10), pg_temp.d(12), 'Passport office appointment');
select pg_temp.fails($f$insert into leaves (employee_id, type, duration, half_session, from_date, to_date, reason) values (auth.uid(), 'casual', 'half', 'first', pg_temp.d(10), pg_temp.d(10), 'Same half again')$f$, 'same half twice');
insert into leaves (employee_id, type, duration, half_session, from_date, to_date, reason)
  values (auth.uid(), 'casual', 'half', 'second', pg_temp.d(10), pg_temp.d(10), 'Afternoon too, family function');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(10), pg_temp.d(10), '10:00', '10:30', 'Permission inside the half day')$f$, 'permission inside a half-day leave');
select pg_temp.fails($f$insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'casual', pg_temp.d(9), pg_temp.d(11), 'Full days over the half days')$f$, 'full leave over a half day');
commit;
select pg_temp.ok((select from_date = to_date and days = 0.5 and paid_days = 0.5 and lop_days = 0 and not abrupt
  from leaves where employee_id = '00000000-0000-0000-0000-0000000d5e04' and half_session = 'first'), 'half day = ½ day, one day only, paid with notice');
select pg_temp.ok((select paid_days = 0.5 and lop_days = 0 from leaves where employee_id = '00000000-0000-0000-0000-0000000d5e04' and half_session = 'second'), 'second half: its own paid allowance');

-- Half day goes Sr → CEO as usual
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e02');
select pg_temp.fails($f$update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000d5e04' and half_session = 'first'$f$, 'Sr gives the final approval for a half day');
update leaves set status = 'sr_approved' where employee_id = '00000000-0000-0000-0000-0000000d5e04' and half_session = 'first';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e01');
update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000d5e04' and half_session = 'first';
commit;

-- ═══ Late marks (office 09:40, grace 40 → on time until 10:20; halves split at 13:50) ═══
-- A: approved permission 09:40–10:40 on d(3): 10:35 is on time, 10:50 is 10 min late
insert into attendance (employee_id, work_type, date, clock_in_time) values
 ('00000000-0000-0000-0000-0000000d5e03', 'site', pg_temp.d(3), (pg_temp.d(3) + time '10:35') at time zone 'Asia/Kolkata');
select pg_temp.ok((select late_minutes = 0 from attendance where employee_id = '00000000-0000-0000-0000-0000000d5e03' and date = pg_temp.d(3)), 'permission covers the late arrival');
-- B: approved morning half day on d(10): 14:00 is on time, 14:45 is late
insert into attendance (employee_id, work_type, date, clock_in_time) values
 ('00000000-0000-0000-0000-0000000d5e04', 'site', pg_temp.d(10), (pg_temp.d(10) + time '14:45') at time zone 'Asia/Kolkata');
select pg_temp.ok((select late_minutes = 55 from attendance where employee_id = '00000000-0000-0000-0000-0000000d5e04' and date = pg_temp.d(10)), 'half day: late from 13:50 + grace, minutes after 13:50');
-- C: permission approved AFTER the late clock-in removes the late mark
insert into attendance (employee_id, work_type, date, clock_in_time) values
 ('00000000-0000-0000-0000-0000000d5e05', 'site', pg_temp.d(0), (pg_temp.d(0) + time '10:30') at time zone 'Asia/Kolkata');
select pg_temp.ok((select late_minutes = 50 from attendance where employee_id = '00000000-0000-0000-0000-0000000d5e05' and date = pg_temp.d(0)), 'late before the permission');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e05');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(0), pg_temp.d(0), '09:40', '10:40', 'Vehicle breakdown on the way');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e01');
update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-0000000d5e05' and type = 'permission';
commit;
select pg_temp.ok((select late_minutes = 0 from attendance where employee_id = '00000000-0000-0000-0000-0000000d5e05' and date = pg_temp.d(0)), 'late mark removed after approval');

-- ═══ Team attendance and payroll ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e05');   -- Jr Admin Manager views
select pg_temp.ok((select count(*) = 2 and bool_and(duration = 'half') from team_leave_on(pg_temp.d(10)) where employee_id = '00000000-0000-0000-0000-0000000d5e04'), 'team view: both halves');
select pg_temp.ok((select perm_from = '09:40' and perm_to = '10:40' and status = 'approved' from team_leave_on(pg_temp.d(3))), 'team view: permission time');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d5e01');
select pg_temp.ok((select casual_paid = 0.5 from leave_month_summary(pg_temp.d(10)) where full_name = 'LS B'), 'payroll: half day = 0.5');
select pg_temp.ok((select permissions = 1 from leave_month_summary(pg_temp.d(3)) where full_name = 'LS A'), 'payroll: permissions counted');
commit;

select 'ALL SHORT LEAVE CHECKS PASSED';

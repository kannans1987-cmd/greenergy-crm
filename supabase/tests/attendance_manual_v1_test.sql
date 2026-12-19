-- CEO adds attendance for days the person could not clock in (phone problem): checks, absence replaced, report, alerts.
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
create or replace function pg_temp.t(n int, hm text) returns timestamptz language sql as $f$
  select (((now() at time zone 'Asia/Kolkata')::date + n) + hm::time) at time zone 'Asia/Kolkata' $f$;
create or replace function pg_temp.d(n int) returns date language sql as $f$ select (now() at time zone 'Asia/Kolkata')::date + n $f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

update business_settings set data = data || '{"week_off": []}' where key = 'leave';
insert into office_locations (name, lat, lng, radius_m, active) values ('MA Office', 11.93, 79.83, 150, true);

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000ad001', 'ma-ceo@gss.test', now(), '{"full_name":"MA CEO"}'),
 ('00000000-0000-0000-0000-0000000ad002', 'ma-r@gss.test',   now(), '{"full_name":"MA Ravi"}'),
 ('00000000-0000-0000-0000-0000000ad003', 'ma-sr@gss.test',  now(), '{"full_name":"MA Senior"}');
update profiles set status = 'active' where email like 'ma-%@gss.test';
update profiles set role = 'admin' where email = 'ma-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'ma-sr@gss.test';
update profiles set designation = 'Solar Technician' where email = 'ma-r@gss.test';
-- an absence was recorded for him three days ago (he was actually at work); casual leave seven days ago
insert into leaves (employee_id, type, from_date, to_date, status, reason) values
 ('00000000-0000-0000-0000-0000000ad002', 'absence', pg_temp.d(-6), pg_temp.d(-6), 'approved', 'Did not clock in'),
 ('00000000-0000-0000-0000-0000000ad002', 'casual',  pg_temp.d(-7), pg_temp.d(-7), 'approved', 'Wedding');

-- Not the person, not the Sr Admin Manager
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad002');
select pg_temp.fails($f$select add_attendance(auth.uid(), pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'staff');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad003');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'senior');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad001');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'site', null, 'present', 'gps')$f$, 'reason too short');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(1), pg_temp.t(1, '09:30'), pg_temp.t(1, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'future day');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-2, '09:30'), pg_temp.t(-2, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'clock-in on another day');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '18:30'), pg_temp.t(-3, '09:15'), 'site', null, 'present', 'Phone problem')$f$, 'out before in');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '09:30'), null, 'site', null, 'present', 'Phone problem')$f$, 'past day needs a clock-out');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'home', null, 'present', 'Phone problem')$f$, 'bad place');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-7), pg_temp.t(-7, '09:30'), pg_temp.t(-7, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'on casual leave');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad001', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'site', null, 'present', 'Phone problem')$f$, 'not the CEO');

-- Monday: at the office, full day
select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '18:15'), 'office', null, 'present', 'Phone GPS not working');
select pg_temp.ok((select manual_entry and work_type = 'office' and total_hours between 8.7 and 8.8 and late_minutes = 0 and corrected_by is not null
                     from attendance where employee_id = '00000000-0000-0000-0000-0000000ad002' and date = pg_temp.d(-3)), 'office day added, hours worked out');
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '17:00'), pg_temp.t(-3, '19:00'), 'site', null, 'present', 'Phone problem')$f$, 'overlap');
select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-3), pg_temp.t(-3, '18:30'), pg_temp.t(-3, '19:45'), 'outside', null, 'present', 'EB office visit after work');
select pg_temp.ok((select count(*) = 2 and max(session_no) = 2 from attendance where employee_id = '00000000-0000-0000-0000-0000000ad002' and date = pg_temp.d(-3)), 'second session');

-- Tuesday: half day
select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-4), pg_temp.t(-4, '09:30'), pg_temp.t(-4, '13:30'), 'site', null, 'half_day', 'App would not open');
-- came late, excused
select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-5), pg_temp.t(-5, '11:00'), pg_temp.t(-5, '18:00'), 'site', null, 'present', 'Phone was dead, came after bank work', false, true);
select pg_temp.ok((select late_minutes > 0 and late_excused from attendance where employee_id = '00000000-0000-0000-0000-0000000ad002' and date = pg_temp.d(-5)), 'late excused');
-- the recorded absence: refused until "cancel the absence" is ticked
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-6), pg_temp.t(-6, '09:30'), pg_temp.t(-6, '18:00'), 'site', null, 'present', 'Was at work, phone problem')$f$, 'absence needs the tick');
select (add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(-6), pg_temp.t(-6, '09:30'), pg_temp.t(-6, '18:00'), 'site', null, 'present', 'Was at work, phone problem', true))->>'absence_cancelled';
select pg_temp.ok((select status = 'cancelled' and cancel_reason like 'Was at work%' from leaves where employee_id = '00000000-0000-0000-0000-0000000ad002' and type = 'absence'), 'absence cancelled');
-- today, still working: no clock-out yet
select add_attendance('00000000-0000-0000-0000-0000000ad002', pg_temp.d(0), greatest(now() - interval '1 minute', pg_temp.t(0, '00:00')), null, 'site', null, 'present', 'Phone dead this morning');

commit;
-- A forgotten open session on an earlier day (5:40 PM, never clocked out) must not block later days
insert into auth.users (id, email, invited_at, raw_user_meta_data) values ('00000000-0000-0000-0000-0000000ad004', 'ma-k@gss.test', now(), '{"full_name":"MA Kumar"}');
update profiles set status = 'active', designation = 'Helper' where email = 'ma-k@gss.test';
insert into attendance (employee_id, work_type, date, clock_in_time) values
 ('00000000-0000-0000-0000-0000000ad004', 'site', pg_temp.d(-12), pg_temp.t(-12, '17:40')),
 ('00000000-0000-0000-0000-0000000ad004', 'site', pg_temp.d(-9),  pg_temp.t(-9, '17:40'));
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad001');
select add_attendance('00000000-0000-0000-0000-0000000ad004', pg_temp.d(-10), pg_temp.t(-10, '09:58'), pg_temp.t(-10, '18:48'), 'site', null, 'present', 'phone issue');
select pg_temp.ok((select count(*) = 1 from attendance where employee_id = '00000000-0000-0000-0000-0000000ad004' and date = pg_temp.d(-10)), 'old open session does not block');
-- same day open session: refused with a clear message, then merged
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad004', pg_temp.d(-9), pg_temp.t(-9, '09:58'), pg_temp.t(-9, '18:48'), 'site', null, 'present', 'phone issue')$f$, 'same-day open session needs the tick');
select (add_attendance('00000000-0000-0000-0000-0000000ad004', pg_temp.d(-9), pg_temp.t(-9, '09:58'), pg_temp.t(-9, '18:48'), 'site', null, 'present', 'phone issue', false, false, true))->>'merged';
select pg_temp.ok((select count(*) = 1 and min(to_char(clock_in_time at time zone 'Asia/Kolkata', 'HH24:MI')) = '09:58' and min(to_char(clock_out_time at time zone 'Asia/Kolkata', 'HH24:MI')) = '18:48'
                          and min(total_hours) between 8.8 and 8.9 and bool_and(manual_entry)
                     from attendance where employee_id = '00000000-0000-0000-0000-0000000ad004' and date = pg_temp.d(-9)), 'merged into one session 09:58 → 18:48');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad001');

select pg_temp.ok((select count(*) = 0 from attendance_days(pg_temp.d(-6), pg_temp.d(-3)) where full_name = 'MA Ravi' and first_in is null), 'report: no absent days left');
select pg_temp.ok((select half_day and manual from attendance_days(pg_temp.d(-4), pg_temp.d(-4)) where full_name = 'MA Ravi'), 'report: half day, added');
select pg_temp.ok((select leave_type is null from attendance_days(pg_temp.d(-6), pg_temp.d(-6)) where full_name = 'MA Ravi'), 'report: absence gone');
commit;

select pg_temp.ok((select count(*) = 6 from notifications where user_id = '00000000-0000-0000-0000-0000000ad002' and title = 'Attendance added by the CEO'), 'told each time');
select pg_temp.ok((select count(*) = 0 from notifications where title like 'Late today%' and (user_id = '00000000-0000-0000-0000-0000000ad002' or title like '%MA Ravi')), 'no late alerts for added days');
select pg_temp.ok((select count(*) = 8 from audit_log where action_type = 'attendance_add'), 'audit log');

-- An extra clock-in at 5:40 PM after a full first session: the CEO removes it
insert into attendance (employee_id, work_type, date, clock_in_time, clock_out_time) values
 ('00000000-0000-0000-0000-0000000ad004', 'site', pg_temp.d(-15), pg_temp.t(-15, '09:49'), pg_temp.t(-15, '17:40'));
insert into attendance (employee_id, work_type, date, clock_in_time) values
 ('00000000-0000-0000-0000-0000000ad004', 'site', pg_temp.d(-15), pg_temp.t(-15, '17:40'));
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad004');
select pg_temp.fails($f$select remove_attendance((select id from attendance where date = pg_temp.d(-15) and session_no = 2 and employee_id = auth.uid()), 'Clocked in by mistake')$f$, 'staff cannot remove');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ad001');
select pg_temp.fails($f$select remove_attendance((select id from attendance where date = pg_temp.d(-15) and session_no = 2 and employee_id = '00000000-0000-0000-0000-0000000ad004'), 'x')$f$, 'reason needed');
select remove_attendance((select id from attendance where date = pg_temp.d(-15) and session_no = 2 and employee_id = '00000000-0000-0000-0000-0000000ad004'), 'Clocked in again by mistake');
select pg_temp.ok((select count(*) = 1 and bool_and(clock_out_time is not null) from attendance where employee_id = '00000000-0000-0000-0000-0000000ad004' and date = pg_temp.d(-15)), 'extra session removed');
-- times overlapping a CLOSED session the same day: refused, then that session takes the new times
select pg_temp.fails($f$select add_attendance('00000000-0000-0000-0000-0000000ad004', pg_temp.d(-15), pg_temp.t(-15, '09:46'), pg_temp.t(-15, '17:38'), 'site', null, 'present', 'phone error')$f$, 'same-day closed session needs the tick');
select add_attendance('00000000-0000-0000-0000-0000000ad004', pg_temp.d(-15), pg_temp.t(-15, '09:46'), pg_temp.t(-15, '17:38'), 'site', null, 'present', 'phone error', false, true, true);
select pg_temp.ok((select count(*) = 1 and min(to_char(clock_in_time at time zone 'Asia/Kolkata', 'HH24:MI')) = '09:46' and min(to_char(clock_out_time at time zone 'Asia/Kolkata', 'HH24:MI')) = '17:38'
                     from attendance where employee_id = '00000000-0000-0000-0000-0000000ad004' and date = pg_temp.d(-15)), 'closed session corrected to 09:46 → 17:38');
-- removing the first session renumbers the rest
select remove_attendance((select id from attendance where employee_id = '00000000-0000-0000-0000-0000000ad002' and date = pg_temp.d(-3) and session_no = 1), 'Duplicate entry removed');
select pg_temp.ok((select count(*) = 1 and min(session_no) = 1 from attendance where employee_id = '00000000-0000-0000-0000-0000000ad002' and date = pg_temp.d(-3)), 'renumbered');
commit;
select pg_temp.ok((select count(*) = 2 from audit_log where action_type = 'attendance_removed' and metadata ? 'clock_in_time'), 'old times kept');

select 'ALL MANUAL ATTENDANCE CHECKS PASSED';

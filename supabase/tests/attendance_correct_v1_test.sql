-- The CEO corrects a wrong clock-in / clock-out (also one set by hand); nobody else can; hours, late mark,
-- notice and audit follow. Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
-- a time on a day n days from today, Indian time
create or replace function pg_temp.t(n int, hm text) returns timestamptz language sql as $f$
  select (((now() at time zone 'Asia/Kolkata')::date + n) + hm::time) at time zone 'Asia/Kolkata' $f$;
create or replace function pg_temp.d(n int) returns date language sql as $f$ select (now() at time zone 'Asia/Kolkata')::date + n $f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

update business_settings set data = data || '{"week_off": []}' where key = 'leave';

-- a01 CEO · a02 Deviga · a03 field staff · a04 forgot to clock out · a05 Sr Admin Manager
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000ac001', 'ac-ceo@gss.test', now(), '{"full_name":"AC CEO"}'),
 ('00000000-0000-0000-0000-0000000ac002', 'ac-a@gss.test',   now(), '{"full_name":"AC Deviga"}'),
 ('00000000-0000-0000-0000-0000000ac003', 'ac-b@gss.test',   now(), '{"full_name":"AC Field"}'),
 ('00000000-0000-0000-0000-0000000ac004', 'ac-c@gss.test',   now(), '{"full_name":"AC Forgot"}'),
 ('00000000-0000-0000-0000-0000000ac005', 'ac-sr@gss.test',  now(), '{"full_name":"AC Senior"}');
update profiles set status = 'active' where email like 'ac-%@gss.test';
update profiles set role = 'admin' where email = 'ac-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'ac-sr@gss.test';

insert into attendance (id, employee_id, work_type, date, clock_in_time, clock_out_time) values
 -- Deviga: the CEO typed 21:45 instead of 18:30 two days ago
 ('ac000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000ac002', 'site', pg_temp.d(-2), pg_temp.t(-2, '09:30'), pg_temp.t(-2, '21:45')),
 -- Deviga: clocked in late four days ago (11:00)
 ('ac000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000ac002', 'site', pg_temp.d(-4), pg_temp.t(-4, '11:00'), pg_temp.t(-4, '18:00')),
 -- field staff: two sessions
 ('ac000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000ac003', 'site', pg_temp.d(-2), pg_temp.t(-2, '09:00'), pg_temp.t(-2, '12:00')),
 ('ac000000-0000-0000-0000-000000000004', '00000000-0000-0000-0000-0000000ac003', 'site', pg_temp.d(-2), pg_temp.t(-2, '13:00'), pg_temp.t(-2, '17:00')),
 -- forgot to clock out three days ago
 ('ac000000-0000-0000-0000-000000000005', '00000000-0000-0000-0000-0000000ac004', 'site', pg_temp.d(-3), pg_temp.t(-3, '09:15'), null);
select pg_temp.ok((select late_minutes > 0 from attendance where id = 'ac000000-0000-0000-0000-000000000002'), 'late to start with');

-- Staff (even the person) and the Sr Admin Manager cannot
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ac002');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '23:00'), 'more hours')$$, 'staff corrects', 'Only the CEO');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ac005');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '18:30'), 'wrong')$$, 'Sr corrects', 'Only the CEO');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ac001');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '18:30'), '')$$, 'no reason', 'Say why');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '08:30'), 'typo')$$, 'out before in', 'must be after');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, now() + interval '2 hours', 'typo')$$, 'future', 'not happened');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', pg_temp.t(-3, '09:30'), pg_temp.t(-2, '18:30'), 'typo')$$, 'clock-in on another day', 'must stay');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-1, '08:00'), 'typo')$$, 'longer than 20 h', '20 hours');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '21:45'), 'same')$$, 'nothing changed', 'Nothing changed');
select pg_temp.fails($$select correct_attendance('ac000000-0000-0000-0000-000000000003', null, pg_temp.t(-2, '14:00'), 'stayed longer')$$, 'overlaps the next session', 'overlaps');
-- the real correction
select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '18:30'), 'Typed 21:45 by mistake, she left at 18:30');
-- filling a forgotten clock-out needs no reason
select correct_attendance('ac000000-0000-0000-0000-000000000005', null, pg_temp.t(-3, '18:00'), null);
-- moving the first clock-in clears the late mark
select correct_attendance('ac000000-0000-0000-0000-000000000002', pg_temp.t(-4, '09:35'), pg_temp.t(-4, '18:00'), 'Biometric showed 09:35');
commit;

select pg_temp.ok((select total_hours = 9.00 and corrected_by = '00000000-0000-0000-0000-0000000ac001' and corrected_at is not null
                          and correction_note = 'Typed 21:45 by mistake, she left at 18:30'
                   from attendance where id = 'ac000000-0000-0000-0000-000000000001'), 'Deviga: 9 h, with who and why');
select pg_temp.ok((select clock_in_time = pg_temp.t(-2, '09:30') from attendance where id = 'ac000000-0000-0000-0000-000000000001'), 'clock-in untouched');
select pg_temp.ok((select message like 'Clock-out 09:45 PM → 06:30 PM · 9.00 h · Reason: Typed 21:45%' from notifications
                   where user_id = '00000000-0000-0000-0000-0000000ac002' and title = 'Your attendance on ' || to_char(pg_temp.d(-2), 'DD Mon') || ' was corrected by the CEO'),
                  'Deviga told what changed');
select pg_temp.ok(exists (select 1 from audit_log where action_type = 'attendance_corrected' and target_id = 'ac000000-0000-0000-0000-000000000001'
                          and metadata ->> 'reason' like 'Typed 21:45%' and (metadata ->> 'old_out')::timestamptz = pg_temp.t(-2, '21:45')), 'audit keeps the old time');
select pg_temp.ok((select total_hours = 8.75 and correction_note is null from attendance where id = 'ac000000-0000-0000-0000-000000000005'), 'forgotten clock-out filled');
select pg_temp.ok((select late_minutes = 0 and total_hours = 8.42 from attendance where id = 'ac000000-0000-0000-0000-000000000002'), 'late mark gone after the clock-in moved');

-- Staff still cannot change times directly
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ac002');
update attendance set clock_out_time = pg_temp.t(-2, '23:00'), corrected_by = null where id = 'ac000000-0000-0000-0000-000000000001';
commit;
select pg_temp.ok((select clock_out_time = pg_temp.t(-2, '18:30') and corrected_by is not null from attendance where id = 'ac000000-0000-0000-0000-000000000001'), 'staff direct edit ignored');

-- A second correction of the same session
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000ac001');
select correct_attendance('ac000000-0000-0000-0000-000000000001', null, pg_temp.t(-2, '18:40'), 'Checked CCTV: 18:40');
commit;
select pg_temp.ok((select total_hours = 9.17 and correction_note = 'Checked CCTV: 18:40' from attendance where id = 'ac000000-0000-0000-0000-000000000001'), 'corrected again');

select 'ALL ATTENDANCE CORRECTION CHECKS PASSED';

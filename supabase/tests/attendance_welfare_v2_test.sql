-- Attendance report and meal welfare for field staff: breakfast / lunch / daily allowance / dinner, CEO sanctions, privacy.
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
select pg_temp.ok((select data->>'daily_amount' = '47' and data->>'breakfast_before' = '07:30' from business_settings where key = 'welfare'), 'v1 setting moved to meal rules');

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000af001', 'wf-ceo@gss.test', now(), '{"full_name":"WF CEO"}'),
 ('00000000-0000-0000-0000-0000000af002', 'wf-a@gss.test',   now(), '{"full_name":"WF Asha"}'),
 ('00000000-0000-0000-0000-0000000af003', 'wf-b@gss.test',   now(), '{"full_name":"WF Bala"}'),
 ('00000000-0000-0000-0000-0000000af004', 'wf-sr@gss.test',  now(), '{"full_name":"WF Senior"}'),
 ('00000000-0000-0000-0000-0000000af005', 'wf-o@gss.test',   now(), '{"full_name":"WF Office"}');
update profiles set status = 'active' where email like 'wf-%@gss.test';
update profiles set role = 'admin' where email = 'wf-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'wf-sr@gss.test';
update profiles set designation = 'Solar Technician' where email = 'wf-a@gss.test';
update profiles set attendance_mode = 'field' where email = 'wf-b@gss.test';
update profiles set designation = 'Accountant', attendance_mode = 'office' where email = 'wf-o@gss.test';

insert into attendance (employee_id, work_type, date, clock_in_time, clock_out_time) values
 ('00000000-0000-0000-0000-0000000af002', 'site', pg_temp.d(-2), pg_temp.t(-2, '07:00'), pg_temp.t(-2, '19:15')),   -- 50+100+50
 ('00000000-0000-0000-0000-0000000af002', 'site', pg_temp.d(-3), pg_temp.t(-3, '09:45'), pg_temp.t(-3, '18:00')),   -- 47
 ('00000000-0000-0000-0000-0000000af002', 'site', pg_temp.d(-5), pg_temp.t(-5, '07:10'), pg_temp.t(-5, '15:00')),   -- breakfast only
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-2), pg_temp.t(-2, '09:45'), pg_temp.t(-2, '12:00')),   -- two sessions …
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-2), pg_temp.t(-2, '13:00'), pg_temp.t(-2, '19:30')),   -- … 47+50
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-1), pg_temp.t(-1, '09:00'), null),                     -- forgot to clock out
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-3), pg_temp.t(-3, '10:45'), pg_temp.t(-3, '18:30')),   -- by 11:30: 47
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-4), pg_temp.t(-4, '11:45'), pg_temp.t(-4, '18:00')),   -- after 11:30: 23.5
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-5), pg_temp.t(-5, '11:45'), pg_temp.t(-5, '19:30')),   -- 23.5 + 23.5
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-6), pg_temp.t(-6, '12:30'), pg_temp.t(-6, '17:00')),   -- left before 6: nothing
 ('00000000-0000-0000-0000-0000000af005', 'site', pg_temp.d(-2), pg_temp.t(-2, '07:00'), pg_temp.t(-2, '19:30')); -- office: not field
insert into leaves (employee_id, type, from_date, to_date, status, reason) values ('00000000-0000-0000-0000-0000000af002', 'casual', pg_temp.d(-4), pg_temp.d(-4), 'approved', 'Family function');

-- Asha (technician) sees only herself
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af002');
select pg_temp.ok((select count(distinct employee_id) = 1 and count(*) = 6 from attendance_days(pg_temp.d(-5), pg_temp.d(0))), 'staff: own six days');
select pg_temp.ok((select eligible = 200 and early_in and late_out and field_staff and welfare_parts = 'Breakfast ₹50 + Lunch ₹100 + Dinner ₹50' from attendance_days(pg_temp.d(-2), pg_temp.d(-2))), '7:00 → 19:15 = 200');
select pg_temp.ok((select eligible = 47 and welfare_parts = 'Daily ₹47' and worked_minutes > 480 from attendance_days(pg_temp.d(-3), pg_temp.d(-3))), '9:45 → 18:00 = 47');
select pg_temp.ok((select eligible = 50 from attendance_days(pg_temp.d(-5), pg_temp.d(-5))), 'early but left at 3 PM: breakfast only');
select pg_temp.ok((select leave_type = 'casual' and eligible = 0 from attendance_days(pg_temp.d(-4), pg_temp.d(-4))), 'leave shown');
select pg_temp.ok((select count(*) = 3 and max(day) = pg_temp.d(0) from attendance_days(pg_temp.d(-2), pg_temp.d(5))), 'not after today');
select pg_temp.fails($f$select sanction_welfare(auth.uid(), pg_temp.d(-2), 50, null)$f$, 'staff cannot sanction');
select pg_temp.fails($f$select * from attendance_days(pg_temp.d(-90), pg_temp.d(0))$f$, 'too long a period');
select pg_temp.fails($f$insert into welfare_sanctions (employee_id, day, amount, status) values (auth.uid(), pg_temp.d(-2), 50, 'sanctioned')$f$, 'direct insert');
commit;

-- Sr Admin Manager sees the team, cannot sanction
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af004');
select pg_temp.ok((select count(distinct employee_id) = 4 from attendance_days(pg_temp.d(-3), pg_temp.d(-1))), 'senior: four staff, CEO not listed');
select pg_temp.ok((select eligible = 97 and sessions = 2 and welfare_parts = 'Daily ₹47 + Dinner ₹50' from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Bala'), '9:45 → 19:30 = 47 + 50');
select pg_temp.ok((select eligible = 47 from attendance_days(pg_temp.d(-3), pg_temp.d(-3)) where full_name = 'WF Bala'), 'came at 10:45 (by 11:30): 47');
select pg_temp.ok((select eligible = 23.5 and welfare_parts = 'Half day ₹23.5' from attendance_days(pg_temp.d(-4), pg_temp.d(-4)) where full_name = 'WF Bala'), '11:45 → 18:00 = 23.5');
select pg_temp.ok((select eligible = 47 and welfare_parts = 'Half day ₹23.5 + Evening extra ₹23.5' from attendance_days(pg_temp.d(-5), pg_temp.d(-5)) where full_name = 'WF Bala'), '11:45 → 19:30 = 23.5 + 23.5');
select pg_temp.ok((select eligible = 0 from attendance_days(pg_temp.d(-6), pg_temp.d(-6)) where full_name = 'WF Bala'), '12:30 → 17:00 = nothing');
select pg_temp.ok((select open_session and eligible = 0 from attendance_days(pg_temp.d(-1), pg_temp.d(-1)) where full_name = 'WF Bala'), 'forgot clock-out: nothing');
select pg_temp.ok((select eligible = 0 and not field_staff from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Office'), 'office staff: not paid');
select pg_temp.fails($f$select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))$f$, 'senior cannot sanction');
commit;

-- CEO decides
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 0, ' ')$f$, 'reject needs a reason');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-4), 50, null)$f$, 'no attendance that day');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 9000, null)$f$, 'too much');
select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 150, 'No dinner bill');
select pg_temp.ok((select sanction_status = 'sanctioned' and sanction_amount = 150 from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Asha'), 'sanctioned 150');
select pg_temp.ok((select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))) = 6, 'bulk: the six pending days');
select pg_temp.ok((select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))) = 0, 'bulk again: nothing');
select pg_temp.ok((select amount = 150 from welfare_sanctions where employee_id = '00000000-0000-0000-0000-0000000af002' and day = pg_temp.d(-2)), 'bulk kept my 150');
select clear_welfare('00000000-0000-0000-0000-0000000af003', pg_temp.d(-2));
select pg_temp.ok((select sanction_status is null from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Bala'), 'undo → pending');
commit;
select pg_temp.ok((select count(*) = 2 from notifications where user_id = '00000000-0000-0000-0000-0000000af002' and type = 'welfare'), 'Asha told twice (single + bulk)');

-- Rule changes
update business_settings set data = data || '{"dinner_amount": 80}' where key = 'welfare';
update business_settings set data = data || '{"field_only": false}' where key = 'welfare';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.ok((select eligible = 127 from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Bala'), 'new dinner amount');
select pg_temp.ok((select eligible = 230 from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Office'), 'everyone: office paid too');
commit;
update business_settings set data = data || '{"enabled": false}' where key = 'welfare';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.ok((select sum(eligible) = 0 from attendance_days(pg_temp.d(-5), pg_temp.d(0))), 'switched off');
commit;

select 'ALL WELFARE CHECKS PASSED';

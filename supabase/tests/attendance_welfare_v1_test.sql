-- Attendance report and welfare: early clock-in / late clock-out flags, eligible amount, CEO sanctions, privacy.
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
update business_settings set data = '{"enabled": true, "early_before": "08:30", "early_amount": 50, "late_after": "19:30", "late_amount": 100, "weekoff_amount": 0}' where key = 'welfare';

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000af001', 'wf-ceo@gss.test', now(), '{"full_name":"WF CEO"}'),
 ('00000000-0000-0000-0000-0000000af002', 'wf-a@gss.test',   now(), '{"full_name":"WF Asha"}'),
 ('00000000-0000-0000-0000-0000000af003', 'wf-b@gss.test',   now(), '{"full_name":"WF Bala"}'),
 ('00000000-0000-0000-0000-0000000af004', 'wf-sr@gss.test',  now(), '{"full_name":"WF Senior"}');
update profiles set status = 'active' where email like 'wf-%@gss.test';
update profiles set role = 'admin' where email = 'wf-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'wf-sr@gss.test';

insert into attendance (employee_id, work_type, date, clock_in_time, clock_out_time) values
 ('00000000-0000-0000-0000-0000000af002', 'site', pg_temp.d(-2), pg_temp.t(-2, '08:00'), pg_temp.t(-2, '18:00')),   -- early
 ('00000000-0000-0000-0000-0000000af002', 'site', pg_temp.d(-3), pg_temp.t(-3, '09:30'), pg_temp.t(-3, '20:15')),   -- late out
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-2), pg_temp.t(-2, '07:45'), pg_temp.t(-2, '12:00')),   -- early …
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-2), pg_temp.t(-2, '13:00'), pg_temp.t(-2, '21:00')),   -- … and late out
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-1), pg_temp.t(-1, '09:00'), null),                     -- forgot to clock out
 ('00000000-0000-0000-0000-0000000af003', 'site', pg_temp.d(-3), pg_temp.t(-3, '10:00'), pg_temp.t(-3, '18:00'));   -- normal
insert into leaves (employee_id, type, from_date, to_date, status, reason) values ('00000000-0000-0000-0000-0000000af002', 'casual', pg_temp.d(-4), pg_temp.d(-4), 'approved', 'Family function');

-- Asha sees only herself; flags and amounts
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af002');
select pg_temp.ok((select count(distinct employee_id) = 1 and count(*) = 6 from attendance_days(pg_temp.d(-5), pg_temp.d(0))), 'staff: own six days');
select pg_temp.ok((select early_in and not late_out and eligible = 50 from attendance_days(pg_temp.d(-2), pg_temp.d(-2))), 'early 08:00 → 50');
select pg_temp.ok((select late_out and not early_in and eligible = 100 and worked_minutes > 600 from attendance_days(pg_temp.d(-3), pg_temp.d(-3))), 'late 20:15 → 100');
select pg_temp.ok((select leave_type = 'casual' and eligible = 0 from attendance_days(pg_temp.d(-4), pg_temp.d(-4))), 'leave shown');
select pg_temp.ok((select count(*) = 3 and max(day) = pg_temp.d(0) from attendance_days(pg_temp.d(-2), pg_temp.d(5))), 'not after today');
select pg_temp.fails($f$select sanction_welfare(auth.uid(), pg_temp.d(-2), 50, null)$f$, 'staff cannot sanction');
select pg_temp.fails($f$select * from attendance_days(pg_temp.d(-90), pg_temp.d(0))$f$, 'too long a period');
select pg_temp.fails($f$insert into welfare_sanctions (employee_id, day, amount, status) values (auth.uid(), pg_temp.d(-2), 50, 'sanctioned')$f$, 'direct insert');
commit;

-- Sr Admin Manager sees the team, cannot sanction
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af004');
select pg_temp.ok((select count(distinct employee_id) = 3 from attendance_days(pg_temp.d(-3), pg_temp.d(-1))), 'senior: three staff, CEO not listed');
select pg_temp.ok((select early_in and late_out and sessions = 2 and eligible = 150 from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Bala'), 'two sessions: first in, last out → 150');
select pg_temp.ok((select open_session and not late_out and eligible = 0 from attendance_days(pg_temp.d(-1), pg_temp.d(-1)) where full_name = 'WF Bala'), 'forgot clock-out: no late flag');
select pg_temp.fails($f$select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))$f$, 'senior cannot sanction');
commit;

-- CEO decides
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 0, ' ')$f$, 'reject needs a reason');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-4), 50, null)$f$, 'no attendance that day');
select pg_temp.fails($f$select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 9000, null)$f$, 'too much');
select sanction_welfare('00000000-0000-0000-0000-0000000af002', pg_temp.d(-2), 40, 'Came at 8:10');
select pg_temp.ok((select sanction_status = 'sanctioned' and sanction_amount = 40 from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Asha'), 'sanctioned 40');
select pg_temp.ok((select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))) = 2, 'bulk: the two pending days');
select pg_temp.ok((select sanction_welfare_all(pg_temp.d(-5), pg_temp.d(0))) = 0, 'bulk again: nothing');
select pg_temp.ok((select amount = 40 from welfare_sanctions where employee_id = '00000000-0000-0000-0000-0000000af002' and day = pg_temp.d(-2)), 'bulk kept my 40');
select clear_welfare('00000000-0000-0000-0000-0000000af003', pg_temp.d(-2));
select pg_temp.ok((select sanction_status is null from attendance_days(pg_temp.d(-2), pg_temp.d(-2)) where full_name = 'WF Bala'), 'undo → pending');
commit;
select pg_temp.ok((select count(*) = 2 from notifications where user_id = '00000000-0000-0000-0000-0000000af002' and type = 'welfare'), 'Asha told twice (single + bulk)');

-- Rule change takes effect; switched off → nothing eligible
update business_settings set data = data || '{"late_amount": 150}' where key = 'welfare';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.ok((select eligible = 150 from attendance_days(pg_temp.d(-3), pg_temp.d(-3)) where full_name = 'WF Asha'), 'new late amount');
commit;
update business_settings set data = data || '{"enabled": false}' where key = 'welfare';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000af001');
select pg_temp.ok((select sum(eligible) = 0 from attendance_days(pg_temp.d(-5), pg_temp.d(0))), 'switched off');
commit;

select 'ALL WELFARE CHECKS PASSED';

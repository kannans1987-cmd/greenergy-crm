-- Lunch break for office staff: clock out, clock in again at the office (1 break a day by default).
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $$;
create or replace function pg_temp.act(u text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true),
         set_config('request.headers', '{"user-agent":"Mozilla/5.0 (Linux; Android 14; SM-A156E) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"}', true);
$$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000d1c01', 'lu-ceo@gss.test',  now(), '{"full_name":"LU CEO"}'),
 ('00000000-0000-0000-0000-0000000d1c02', 'lu-desk@gss.test', now(), '{"full_name":"LU Desk"}');
update profiles set status = 'active' where email like 'lu-%@gss.test';
update profiles set role = 'admin' where email = 'lu-ceo@gss.test';
insert into office_locations (name, lat, lng, radius_m)
  select 'Office', 11.9600, 79.8100, 150 where not exists (select 1 from office_locations where active);
insert into trusted_devices (id, employee_id, secret_hash, status) values
 ('d1000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000d1c02', _sha256_hex(repeat('9', 64)), 'approved');

select pg_temp.ok((select (data ->> 'breaks_per_day')::int = 1 and (data ->> 'lunch_minutes')::int = 60 from business_settings where key = 'office_hours'), 'defaults: 1 break, 60 min');
select pg_temp.ok((select attendance_mode = 'office' from profiles where email = 'lu-desk@gss.test'), 'office staff');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d1c02');
select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office');
select pg_temp.fails($$select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office')$$, 'clock in while clocked in', 'Clock out first');
select attendance_clock_out('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 11.9601, 79.8101, 10, 'Office');
-- back from lunch: only at the office, and only inside the radius
select pg_temp.fails($$select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'outside', null, 12.0, 79.9, 10, 'Somewhere', null, 'other', 'lunch at home')$$, 'after a break: out on work refused', 'At the office');
select pg_temp.fails($$select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 12.0500, 79.9000, 10, 'Home')$$, 'after a break: away from the office', 'Office clock-in works within');
select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office');
select attendance_clock_out('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 11.9601, 79.8101, 10, 'Office');
select pg_temp.fails($$select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office')$$, 'a second break', 'after your break');
commit;

select pg_temp.ok((select array_agg(session_no order by session_no) = '{1,2}' from attendance where employee_id = '00000000-0000-0000-0000-0000000d1c02'), 'morning and afternoon sessions');
select pg_temp.ok((select bool_and(work_type = 'office' and clock_out_time is not null and total_hours is not null) from attendance where employee_id = '00000000-0000-0000-0000-0000000d1c02'), 'both at the office, both with hours');
select pg_temp.ok((select late_minutes = 0 from attendance where employee_id = '00000000-0000-0000-0000-0000000d1c02' and session_no = 2), 'after lunch is never a late mark');

-- 2 breaks a day: a third session is allowed
update business_settings set data = data || '{"breaks_per_day": 2}' where key = 'office_hours';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d1c02');
select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office');
select attendance_clock_out('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 11.9601, 79.8101, 10, 'Office');
select pg_temp.fails($$select attendance_clock_in('d1000000-0000-0000-0000-0000000000d2', repeat('9', 64), 'office', null, 11.9601, 79.8101, 10, 'Office')$$, 'a third break', '2 breaks a day');
commit;
select pg_temp.ok((select count(*) = 3 from attendance where employee_id = '00000000-0000-0000-0000-0000000d1c02'), 'three sessions with 2 breaks');
update business_settings set data = data || '{"breaks_per_day": 1}' where key = 'office_hours';

select 'ALL LUNCH BREAK CHECKS PASSED';

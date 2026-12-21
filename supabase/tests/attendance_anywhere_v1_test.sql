-- "Anywhere" attendance type (attendance_anywhere_v1.sql): clock in from any place, location kept.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.fails(stmt text, what text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then return; end;
  raise exception 'FAILED (should have been refused): %', what;
end $$;
create or replace function pg_temp.act(u text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true),
         set_config('request.headers', '{"user-agent":"Mozilla/5.0 (Linux; Android 14; SM-A156E) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36"}', true);
$$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000a1e01', 'aw-ceo@gss.test', now(), '{"full_name":"AW CEO"}'),
 ('00000000-0000-0000-0000-0000000a1e02', 'aw-pm@gss.test',  now(), '{"full_name":"AW PM"}'),
 ('00000000-0000-0000-0000-0000000a1e03', 'aw-off@gss.test', now(), '{"full_name":"AW Office"}');
update profiles set status = 'active' where email like 'aw-%@gss.test';
update profiles set role = 'admin' where email = 'aw-ceo@gss.test';
insert into office_locations (name, lat, lng, radius_m) values ('Office', 11.9600, 79.8100, 150);
insert into trusted_devices (id, employee_id, secret_hash, status) values
 ('a1e00000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000a1e02', _sha256_hex(repeat('6', 64)), 'approved'),
 ('a1e00000-0000-0000-0000-0000000000d3', '00000000-0000-0000-0000-0000000a1e03', _sha256_hex(repeat('7', 64)), 'approved');

-- Only the CEO can give the "Anywhere" type
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000a1e02');
select pg_temp.fails($$update profiles set attendance_mode = 'anywhere' where id = auth.uid()$$, 'staff giving themselves Anywhere');
commit;
select pg_temp.ok((select attendance_mode = 'office' from profiles where email = 'aw-pm@gss.test'), 'still office');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000a1e01');
update profiles set attendance_mode = 'anywhere' where email = 'aw-pm@gss.test';
commit;
select pg_temp.ok((select attendance_mode = 'anywhere' from profiles where email = 'aw-pm@gss.test'), 'CEO set Anywhere');
select pg_temp.fails($$update profiles set attendance_mode = 'everywhere' where email = 'aw-pm@gss.test'$$, 'unknown type');

-- PM: 25 km from the office, no purpose, then again later from another place
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000a1e02');
select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 'anywhere', null, 12.1800, 79.9000, 12, 'Far site road', null, null, '  Villianur site  ', null);
select attendance_clock_out('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 12.1800, 79.9000, 12, 'Far site road');
select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 'anywhere', null, 11.7000, 79.7000, 20, 'Supplier yard');
select attendance_clock_out('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 11.7000, 79.7000, 20, 'Supplier yard');
select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 'office', null, 11.9601, 79.8101, 10, 'Office');
select pg_temp.fails($$select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 'anywhere', null, 11.7, 79.7, 20, 'x')$$, 'two open sessions');
select attendance_clock_out('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 11.9601, 79.8101, 10, 'Office');
select pg_temp.fails($$select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d2', repeat('6', 64), 'anywhere', null, null, null, null, 'x')$$, 'no GPS');
commit;
select pg_temp.ok((select array_agg(work_type order by session_no) = '{anywhere,anywhere,office}' from attendance where employee_id = '00000000-0000-0000-0000-0000000a1e02'), 'three sessions');
select pg_temp.ok((select purpose_note = 'Villianur site' and purpose is null and office_location_id is null and clock_in_distance_m is null
  and clock_in_lat = 12.18 and clock_in_address = 'Far site road' and project_id is null
  from attendance where employee_id = '00000000-0000-0000-0000-0000000a1e02' and session_no = 1), 'location and note kept, no radius');
select pg_temp.ok((select not is_location_mismatch and total_hours is not null from attendance
  where employee_id = '00000000-0000-0000-0000-0000000a1e02' and session_no = 1), 'clock-out fine, hours counted');

-- Office-type staff cannot use Anywhere (even by calling the database directly)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000a1e03');
select pg_temp.fails($$select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d3', repeat('7', 64), 'anywhere', null, 12.18, 79.9, 12, 'Home')$$, 'office staff clocking in from anywhere');
select pg_temp.fails($$select attendance_clock_in('a1e00000-0000-0000-0000-0000000000d3', repeat('7', 64), 'office', null, 12.18, 79.9, 12, 'Home')$$, 'office radius still checked');
select pg_temp.fails($$insert into attendance (employee_id, work_type, clock_in_lat, clock_in_lng) values (auth.uid(), 'anywhere', 12.18, 79.9)$$, 'direct insert');
commit;
select pg_temp.ok((select count(*) = 0 from attendance where employee_id = '00000000-0000-0000-0000-0000000a1e03'), 'nothing saved for office staff');

select 'ALL ANYWHERE ATTENDANCE CHECKS PASSED';

-- ═══════════════════════════════════════════════════════════════
-- vehicle_km_v1.sql — Vehicle km for field staff (26 Dec 2026)
--
--  * The CEO ticks "Vehicle km" for a person in User Management (profiles.vehicle_km).
--  * At the LAST clock-out of the day they must say which vehicle they used today — Petrol, Electric, or
--    "No own vehicle today" — and, for Petrol / Electric, the odometer reading when they left in the morning
--    and the reading now (office → site → office). No photo. Checked here in the database, so the page
--    cannot skip it.
--  * Forgot to mark the last clock-out? The day shows "km missing"; they can enter it themselves for up to
--    7 days (marked "entered later"), and the CEO can enter or correct any day.
--  * The CEO approves or rejects each day (and may approve fewer km). The rate per km is set by the CEO,
--    separately for petrol and electric (setting 'vehicle_km'); until a rate is set, amounts show as blank.
--    The rate is fixed on the day when it is approved, so changing the rate later does not change paid days.
--  * Checks: end ≥ start; at most max_day_km a day (400 to start with); a start lower than the last reading of
--    the same vehicle type is flagged for the CEO. A GPS estimate (straight line office → each clock-in /
--    clock-out → office) is shown next to the claimed km.
--  * vehicle_km_days(from, to): the report, for the Attendance report and the Excel export.
-- Needs attendance_anywhere_v1.sql and attendance_forgot_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

-- ── Who claims vehicle km (CEO only) ──
alter table profiles add column if not exists vehicle_km boolean not null default false;

create or replace function profile_vehicle_km_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if new.vehicle_km is distinct from old.vehicle_km then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;
drop trigger if exists trg_profile_vehicle_km_guard on profiles;
create trigger trg_profile_vehicle_km_guard before update on profiles
  for each row execute function profile_vehicle_km_guard();

-- ── Rates (CEO sets them later on the Attendance report) ──
insert into business_settings (key, data)
values ('vehicle_km', jsonb_build_object('petrol_rate', null, 'ev_rate', null, 'max_day_km', 400))
on conflict (key) do nothing;

create or replace function vehicle_rate(p_vehicle text) returns numeric
language sql stable security definer set search_path = public as $$
  select case p_vehicle
           when 'petrol' then nullif(setting('vehicle_km')->>'petrol_rate', '')::numeric
           when 'ev'     then nullif(setting('vehicle_km')->>'ev_rate', '')::numeric
         end;
$$;

-- ── One row per person per day ──
create table if not exists vehicle_days (
  employee_id  uuid not null references profiles(id) on delete cascade,
  day          date not null,
  vehicle      text not null check (vehicle in ('petrol', 'ev', 'none')),
  start_km     numeric(9,1) check (start_km >= 0),
  end_km       numeric(9,1) check (end_km >= 0),
  km           numeric(9,1) generated always as (case when vehicle = 'none' then 0 else end_km - start_km end) stored,
  entered_at   timestamptz not null default now(),
  entered_by   uuid references profiles(id) on delete set null,
  entered_late boolean not null default false,       -- entered after the day, from the Attendance page
  flags        text,                                  -- for the CEO, e.g. "start below the last reading 12,450"
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  approved_km  numeric(9,1),
  rate         numeric(10,2),                         -- ₹ per km, fixed when approved
  decided_by   uuid references profiles(id) on delete set null,
  decided_at   timestamptz,
  note         text,
  primary key (employee_id, day),
  check (vehicle = 'none' or (start_km is not null and end_km is not null and end_km >= start_km))
);
create index if not exists vehicle_days_day on vehicle_days (day);

alter table vehicle_days enable row level security;
drop policy if exists "vehicle_days_read" on vehicle_days;
create policy "vehicle_days_read" on vehicle_days for select
  using (employee_id = auth.uid() or can_view_team_attendance());
revoke all on vehicle_days from anon;
grant select on vehicle_days to authenticated;      -- writes only through the functions below

-- Check the readings and save the day (used by clock-out, late entry and the CEO)
create or replace function _vehicle_day_save(p_emp uuid, p_day date, p_vehicle text, p_start numeric, p_end numeric,
                                             p_late boolean, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare v_max numeric := coalesce(nullif(setting('vehicle_km')->>'max_day_km', '')::numeric, 400);
        v_prev vehicle_days%rowtype; v_old vehicle_days%rowtype; v_flag text;
begin
  if p_vehicle is null or p_vehicle not in ('petrol', 'ev', 'none') then
    raise exception 'Choose the vehicle you used today: Petrol, Electric, or No own vehicle today.';
  end if;
  if p_vehicle <> 'none' then
    if p_start is null or p_end is null then raise exception 'Enter the odometer reading when you started and the reading now.'; end if;
    if p_start < 0 or p_end < 0 or p_end > 9999999 then raise exception 'Check the odometer readings.'; end if;
    if p_end < p_start then raise exception 'The reading now must be more than the starting reading.'; end if;
    if p_end - p_start > v_max then
      raise exception 'That is % km in a day, more than the limit of % km. Check the readings, or ask the CEO.', p_end - p_start, v_max;
    end if;
    -- Odometers only go up: flag a start below the last reading of the same kind of vehicle
    select * into v_prev from vehicle_days
     where employee_id = p_emp and day < p_day and vehicle = p_vehicle and end_km is not null
     order by day desc limit 1;
    if found and p_start < v_prev.end_km then
      v_flag := 'Start ' || trim_scale(p_start) || ' is below the last reading ' || trim_scale(v_prev.end_km)
                || ' (' || to_char(v_prev.day, 'DD Mon') || ')';
    end if;
  end if;

  select * into v_old from vehicle_days where employee_id = p_emp and day = p_day for update;
  if found and v_old.status = 'approved' and not is_admin() then
    raise exception 'The km for % are already approved. Ask the CEO to change them.', to_char(p_day, 'DD Mon');
  end if;

  insert into vehicle_days (employee_id, day, vehicle, start_km, end_km, entered_by, entered_late, flags, note)
  values (p_emp, p_day, p_vehicle,
          case when p_vehicle = 'none' then null else round(p_start, 1) end,
          case when p_vehicle = 'none' then null else round(p_end, 1) end,
          auth.uid(), coalesce(p_late, false), v_flag, nullif(btrim(left(p_note, 300)), ''))
  on conflict (employee_id, day) do update set
    vehicle = excluded.vehicle, start_km = excluded.start_km, end_km = excluded.end_km,
    entered_at = now(), entered_by = excluded.entered_by,
    entered_late = vehicle_days.entered_late or excluded.entered_late,
    flags = excluded.flags, note = coalesce(excluded.note, vehicle_days.note),
    -- changed readings go back for approval (the CEO's own change keeps its decision)
    status = case when is_admin() then vehicle_days.status else 'pending' end,
    approved_km = case when is_admin() then vehicle_days.approved_km else null end,
    rate = case when is_admin() then vehicle_days.rate else null end;
end;$$;
revoke execute on function _vehicle_day_save(uuid, date, text, numeric, numeric, boolean, text) from public, anon, authenticated;

-- ── Clock-out: the same as before (attendance_forgot_v1.sql), plus the km at the last clock-out ──
drop function if exists attendance_clock_out(uuid, text, double precision, double precision, double precision, text);
create or replace function attendance_clock_out(
  p_device uuid, p_secret text, p_lat double precision, p_lng double precision, p_accuracy double precision, p_address text,
  p_last boolean default null, p_vehicle text default null, p_odo_start numeric default null, p_odo_end numeric default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare rec attendance%rowtype; v_km boolean;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in again.'; end if;
  perform _check_attendance_device(p_device, p_secret);
  perform pg_advisory_xact_lock(hashtext('attendance:' || auth.uid()::text));
  select * into rec from attendance
    where employee_id = auth.uid() and clock_out_time is null and clock_in_time is not null
    order by clock_in_time desc limit 1;
  if not found then raise exception 'You are not clocked in.'; end if;
  if not attendance_session_is_current(rec.date, rec.clock_in_time) then
    raise exception 'You did not clock out on % (clocked in at %). The CEO will set that time. You can clock in for today now.',
      to_char(rec.date, 'DD Mon'), to_char(rec.clock_in_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
  end if;
  -- Vehicle km: required at the last clock-out of the day for people the CEO ticked
  select coalesce(vehicle_km, false) into v_km from profiles where id = auth.uid();
  if v_km and coalesce(p_last, false) then
    perform _vehicle_day_save(auth.uid(), rec.date, p_vehicle, p_odo_start, p_odo_end, false, null);
  end if;
  update attendance set clock_out_time = now(), clock_out_lat = p_lat, clock_out_lng = p_lng,
         clock_out_accuracy_m = p_accuracy, clock_out_address = left(p_address, 500)
    where id = rec.id;
  return rec.id;
end;$$;
revoke all on function attendance_clock_out(uuid, text, double precision, double precision, double precision, text, boolean, text, numeric, numeric) from public, anon;
grant execute on function attendance_clock_out(uuid, text, double precision, double precision, double precision, text, boolean, text, numeric, numeric) to authenticated;

-- ── Enter a missed day (yourself, up to 7 days back) or any day (the CEO) ──
create or replace function vehicle_day_submit(p_day date, p_vehicle text, p_start numeric, p_end numeric,
                                              p_employee uuid default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_emp uuid := coalesce(p_employee, auth.uid()); v_today date := (now() at time zone 'Asia/Kolkata')::date; who text;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in again.'; end if;
  if p_day is null or p_day > v_today then raise exception 'Choose a day up to today.'; end if;
  if is_admin() then
    if p_day < v_today - 90 then raise exception 'Choose a day in the last 90 days.'; end if;
    if p_note is null or length(btrim(p_note)) < 3 then raise exception 'Say why you are entering or changing these readings.'; end if;
  else
    if v_emp <> auth.uid() then raise exception 'You can only enter your own readings.'; end if;
    if not exists (select 1 from profiles where id = auth.uid() and vehicle_km) then
      raise exception 'Vehicle km is not switched on for you. Ask the CEO.';
    end if;
    if p_day < v_today - 7 then raise exception 'Readings can be entered for up to 7 days back. Ask the CEO for older days.'; end if;
  end if;
  if not exists (select 1 from attendance where employee_id = v_emp and date = p_day and clock_in_time is not null) then
    raise exception 'There is no attendance on % to add km to.', to_char(p_day, 'DD Mon');
  end if;
  perform _vehicle_day_save(v_emp, p_day, p_vehicle, p_start, p_end, not is_admin(), p_note);
  if is_admin() then
    select full_name into who from profiles where id = v_emp;
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
      values (auth.uid(), 'vehicle_km_set', 'profiles', v_emp,
              coalesce(who, 'Staff') || ', ' || to_char(p_day, 'DD Mon') || ': vehicle ' || p_vehicle
              || coalesce(' ' || trim_scale(p_start) || ' → ' || trim_scale(p_end), '') || ' · ' || btrim(p_note));
  end if;
end;$$;
revoke execute on function vehicle_day_submit(date, text, numeric, numeric, uuid, text) from public, anon;
grant execute on function vehicle_day_submit(date, text, numeric, numeric, uuid, text) to authenticated;

-- ── CEO: approve (optionally fewer km), reject with a reason, or put back to pending ──
create or replace function vehicle_day_decide(p_employee uuid, p_day date, p_status text, p_km numeric default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v vehicle_days%rowtype; who text;
begin
  if not is_admin() then raise exception 'Only the CEO approves vehicle km.'; end if;
  select * into v from vehicle_days where employee_id = p_employee and day = p_day for update;
  if not found then raise exception 'No readings for that day.'; end if;
  if p_status = 'approved' then
    if p_km is not null and (p_km < 0 or p_km > v.km) then raise exception 'Approve between 0 and % km.', v.km; end if;
    update vehicle_days set status = 'approved', approved_km = coalesce(round(p_km, 1), v.km), rate = vehicle_rate(v.vehicle),
           decided_by = auth.uid(), decided_at = now(), note = coalesce(nullif(btrim(left(p_note, 300)), ''), note)
     where employee_id = p_employee and day = p_day;
  elsif p_status = 'rejected' then
    if p_note is null or length(btrim(p_note)) < 3 then raise exception 'Write a reason to reject.'; end if;
    update vehicle_days set status = 'rejected', approved_km = 0, rate = null, decided_by = auth.uid(), decided_at = now(),
           note = btrim(left(p_note, 300))
     where employee_id = p_employee and day = p_day;
    insert into notifications (user_id, type, title, message, link)
      values (p_employee, 'attendance', 'Vehicle km not approved',
              to_char(p_day, 'DD Mon') || ': ' || btrim(left(p_note, 200)), '/staff/attendance');
  elsif p_status = 'pending' then
    update vehicle_days set status = 'pending', approved_km = null, rate = null, decided_by = null, decided_at = null
     where employee_id = p_employee and day = p_day;
  else
    raise exception 'Unknown decision.';
  end if;
  select full_name into who from profiles where id = p_employee;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'vehicle_km_' || p_status, 'profiles', p_employee,
            coalesce(who, 'Staff') || ', ' || to_char(p_day, 'DD Mon') || ': ' || p_status
            || coalesce(' ' || trim_scale(coalesce(p_km, v.km)) || ' km', '') || coalesce(' · ' || btrim(p_note), ''));
end;$$;
revoke execute on function vehicle_day_decide(uuid, date, text, numeric, text) from public, anon;
grant execute on function vehicle_day_decide(uuid, date, text, numeric, text) to authenticated;

-- ── Report: every attendance day of the people with Vehicle km (and any day that has readings) ──
create or replace function vehicle_km_days(p_from date, p_to date)
returns table (employee_id uuid, full_name text, designation text, day date, sessions int,
               first_in timestamptz, last_out timestamptz, open_session boolean,
               vehicle text, start_km numeric, end_km numeric, km numeric, gps_km numeric,
               status text, approved_km numeric, rate numeric, amount numeric,
               entered_late boolean, flags text, note text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_team boolean := can_view_team_attendance();
        v_to date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
        o_lat double precision; o_lng double precision;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in.'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Choose a valid period.'; end if;
  if p_to - p_from > 62 then raise exception 'Choose at most two months at a time.'; end if;
  select ol.lat, ol.lng into o_lat, o_lng from office_locations ol where ol.active order by ol.created_at limit 1;
  return query
  with ppl as (
    select pr.id, pr.full_name, pr.designation, pr.vehicle_km from profiles pr
     where pr.status = 'active' and pr.role <> 'admin' and (v_team or pr.id = auth.uid())
  ), att as (
    select a.employee_id as eid, a.date as d, count(*)::int as n, min(a.clock_in_time) as fin, max(a.clock_out_time) as lout,
           bool_or(a.clock_out_time is null) as open_s
      from attendance a
     where a.date between p_from and v_to and a.clock_in_time is not null and a.employee_id in (select id from ppl)
     group by a.employee_id, a.date
  ), pts as (   -- the day's GPS points in order: each clock-in, then its clock-out
    select a.employee_id as eid, a.date as d, a.clock_in_time as at, 0 as k, a.clock_in_lat as lat, a.clock_in_lng as lng
      from attendance a where a.date between p_from and v_to and a.employee_id in (select id from ppl)
    union all
    select a.employee_id, a.date, a.clock_in_time, 1, a.clock_out_lat, a.clock_out_lng
      from attendance a where a.date between p_from and v_to and a.employee_id in (select id from ppl) and a.clock_out_time is not null
  ), legs as (
    select p.eid, p.d, p.lat, p.lng,
           lag(p.lat) over w as plat, lag(p.lng) over w as plng,
           row_number() over w as rn, row_number() over (partition by p.eid, p.d order by p.at desc, p.k desc) as rn_back
      from pts p where p.lat is not null and p.lng is not null
    window w as (partition by p.eid, p.d order by p.at, p.k)
  ), gps as (
    select l.eid, l.d,
           round((sum(case when l.plat is not null then geo_distance_m(l.plat, l.plng, l.lat, l.lng) else 0 end)
                + coalesce(max(case when l.rn = 1 and o_lat is not null then geo_distance_m(o_lat, o_lng, l.lat, l.lng) end), 0)
                + coalesce(max(case when l.rn_back = 1 and o_lat is not null then geo_distance_m(l.lat, l.lng, o_lat, o_lng) end), 0)
                )::numeric / 1000, 1) as km
      from legs l group by l.eid, l.d
  ), days as (
    select t.eid, t.d from att t join ppl p on p.id = t.eid where p.vehicle_km
    union
    select v.employee_id, v.day from vehicle_days v where v.day between p_from and v_to and v.employee_id in (select id from ppl)
  )
  select p.id, p.full_name, p.designation, x.d, coalesce(t.n, 0), t.fin, t.lout, coalesce(t.open_s, false),
         v.vehicle, v.start_km, v.end_km, v.km,
         case when coalesce(v.vehicle, 'petrol') <> 'none' then g.km end,
         case when v.employee_id is null then (case when x.d = (now() at time zone 'Asia/Kolkata')::date then 'not_yet' else 'missing' end) else v.status end,
         v.approved_km,
         coalesce(v.rate, vehicle_rate(v.vehicle)),
         round(case when v.status = 'rejected' then 0
                    else coalesce(v.approved_km, v.km) * coalesce(v.rate, vehicle_rate(v.vehicle)) end, 2),
         coalesce(v.entered_late, false), v.flags, v.note
    from days x
    join ppl p on p.id = x.eid
    left join att t on t.eid = x.eid and t.d = x.d
    left join gps g on g.eid = x.eid and g.d = x.d
    left join vehicle_days v on v.employee_id = x.eid and v.day = x.d
   order by p.full_name, x.d;
end $$;
revoke execute on function vehicle_km_days(date, date) from public, anon;
grant execute on function vehicle_km_days(date, date) to authenticated;

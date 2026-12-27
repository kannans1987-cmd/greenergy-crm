-- RUN_VEHICLE_KM_PHOTO.sql — odometer photos for vehicle km, plus the updated help article.
-- Run once in the Supabase SQL Editor (project mhuljietafrcxrltyygz). Safe to run more than once.

-- ═══════════════════════════════════════════════════════════════
-- vehicle_km_photo_v1.sql — Odometer photos for vehicle km (27 Dec 2026)
--
--  * Morning: after the first clock-in of the day, people with "Vehicle km" choose the vehicle and, for Petrol /
--    Electric, take a photo of the odometer and confirm the reading (vehicle_day_start).
--  * Evening: at the last clock-out, a photo of the odometer and the reading now. If the morning step was
--    missed, both photos are taken then, and the day is flagged for the CEO.
--  * Photos go to the private "vehicle-odometer" bucket, folder = the person's id. Only the person and those
--    who see the team's attendance can open them. Nobody can replace or delete them from the app.
--  * The server reads each photo with AI (/api/vehicle/odo-read) and saves what it read in vehicle_odo_reads.
--    Staff confirm or correct the number; a typed number that differs from the photo is flagged for the CEO.
--    The AI never approves anything.
--  * Days entered later (up to 7 days back) and the CEO's corrections stay numbers only, as before.
-- Needs vehicle_km_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

-- ── Private bucket for odometer photos ──
insert into storage.buckets (id, name, public) values ('vehicle-odometer', 'vehicle-odometer', false)
on conflict (id) do update set public = false;
-- JPEG only, at most 2 MB (the app shrinks photos to about 150 KB before uploading)
do $$ begin
  update storage.buckets set file_size_limit = 2097152, allowed_mime_types = array['image/jpeg']
   where id = 'vehicle-odometer';
exception when undefined_column then null;
end $$;

drop policy if exists "odometer photos read" on storage.objects;
create policy "odometer photos read" on storage.objects for select
  using (bucket_id = 'vehicle-odometer' and (split_part(name, '/', 1) = auth.uid()::text or can_view_team_attendance()));
drop policy if exists "odometer photos upload" on storage.objects;
create policy "odometer photos upload" on storage.objects for insert
  with check (bucket_id = 'vehicle-odometer' and is_staff() and split_part(name, '/', 1) = auth.uid()::text);
-- no update / delete policies: a photo, once taken, stays as it is

-- ── What the AI read from each photo (written only by the server, with the service key) ──
create table if not exists vehicle_odo_reads (
  path        text primary key,                       -- vehicle-odometer/<employee>/<file>.jpg
  employee_id uuid not null references profiles(id) on delete cascade,
  reading     numeric(9,1),                           -- null: could not read a total (ODO) reading
  note        text,                                   -- e.g. "shows the trip meter", "blurred"
  model       text,
  created_at  timestamptz not null default now()
);
create index if not exists vehicle_odo_reads_emp on vehicle_odo_reads (employee_id, created_at desc);
alter table vehicle_odo_reads enable row level security;
drop policy if exists "vehicle_odo_reads_read" on vehicle_odo_reads;
create policy "vehicle_odo_reads_read" on vehicle_odo_reads for select
  using (employee_id = auth.uid() or can_view_team_attendance());
revoke all on vehicle_odo_reads from anon;
grant select on vehicle_odo_reads to authenticated;

-- ── Photo columns; a morning row has the start but no end yet ──
alter table vehicle_days add column if not exists start_photo text;
alter table vehicle_days add column if not exists end_photo text;
alter table vehicle_days drop constraint if exists vehicle_days_check;
alter table vehicle_days drop constraint if exists vehicle_days_readings;
alter table vehicle_days add constraint vehicle_days_readings
  check (vehicle = 'none' or (start_km is not null and (end_km is null or end_km >= start_km)));

-- The photo must be this person's own file in the bucket. Returns when it was uploaded.
create or replace function _odo_photo_at(p_emp uuid, p_path text) returns timestamptz
language sql stable security definer set search_path = public as $$
  select o.created_at from storage.objects o
   where o.bucket_id = 'vehicle-odometer' and o.name = p_path and split_part(o.name, '/', 1) = p_emp::text;
$$;
revoke execute on function _odo_photo_at(uuid, text) from public, anon, authenticated;

-- A warning when the typed reading differs from what the photo shows
create or replace function _odo_photo_flag(p_path text, p_typed numeric, p_label text) returns text
language plpgsql stable security definer set search_path = public as $$
declare r vehicle_odo_reads%rowtype;
begin
  if p_path is null then return null; end if;
  select * into r from vehicle_odo_reads where path = p_path;
  if not found then return null; end if;
  if r.reading is null then return p_label || ' photo could not be read' || coalesce(' (' || r.note || ')', ''); end if;
  if abs(r.reading - p_typed) >= 1 then
    return p_label || ' typed ' || trim_scale(p_typed) || ' but the photo reads ' || trim_scale(r.reading);
  end if;
  return null;
end;$$;
revoke execute on function _odo_photo_flag(text, numeric, text) from public, anon, authenticated;

-- ── Save a day (clock-out, late entry, the CEO): as before, plus the photos ──
drop function if exists _vehicle_day_save(uuid, date, text, numeric, numeric, boolean, text);
create or replace function _vehicle_day_save(p_emp uuid, p_day date, p_vehicle text, p_start numeric, p_end numeric,
                                             p_late boolean, p_note text,
                                             p_start_photo text default null, p_end_photo text default null,
                                             p_extra_flag text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_max numeric := coalesce(nullif(setting('vehicle_km')->>'max_day_km', '')::numeric, 400);
        v_prev vehicle_days%rowtype; v_old vehicle_days%rowtype; v_flags text[] := array[]::text[];
        v_sp text; v_ep text;
begin
  if p_vehicle is null or p_vehicle not in ('petrol', 'ev', 'none') then
    raise exception 'Choose the vehicle you used today: Petrol, Electric, or No own vehicle today.';
  end if;
  select * into v_old from vehicle_days where employee_id = p_emp and day = p_day for update;
  if found and v_old.status = 'approved' and not is_admin() then
    raise exception 'The km for % are already approved. Ask the CEO to change them.', to_char(p_day, 'DD Mon');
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
      v_flags := v_flags || ('Start ' || trim_scale(p_start) || ' is below the last reading ' || trim_scale(v_prev.end_km)
                 || ' (' || to_char(v_prev.day, 'DD Mon') || ')');
    end if;
    -- Photos: new ones must be this person's own files; otherwise keep the morning photo if the vehicle is the same
    if p_start_photo is not null and _odo_photo_at(p_emp, p_start_photo) is null then raise exception 'The morning odometer photo was not found. Take it again.'; end if;
    if p_end_photo is not null and _odo_photo_at(p_emp, p_end_photo) is null then raise exception 'The odometer photo was not found. Take it again.'; end if;
    v_sp := coalesce(p_start_photo, case when v_old.vehicle = p_vehicle then v_old.start_photo end);
    v_ep := coalesce(p_end_photo, case when v_old.vehicle = p_vehicle then v_old.end_photo end);
    v_flags := v_flags || _odo_photo_flag(v_sp, p_start, 'Start') || _odo_photo_flag(v_ep, p_end, 'End');
  end if;
  v_flags := v_flags || p_extra_flag;
  v_flags := array_remove(v_flags, null);

  insert into vehicle_days (employee_id, day, vehicle, start_km, end_km, entered_by, entered_late, flags, note, start_photo, end_photo)
  values (p_emp, p_day, p_vehicle,
          case when p_vehicle = 'none' then null else round(p_start, 1) end,
          case when p_vehicle = 'none' then null else round(p_end, 1) end,
          auth.uid(), coalesce(p_late, false), nullif(array_to_string(v_flags, '; '), ''), nullif(btrim(left(p_note, 300)), ''),
          case when p_vehicle = 'none' then null else v_sp end,
          case when p_vehicle = 'none' then null else v_ep end)
  on conflict (employee_id, day) do update set
    vehicle = excluded.vehicle, start_km = excluded.start_km, end_km = excluded.end_km,
    start_photo = excluded.start_photo, end_photo = excluded.end_photo,
    entered_at = now(), entered_by = excluded.entered_by,
    entered_late = vehicle_days.entered_late or excluded.entered_late,
    flags = excluded.flags, note = coalesce(excluded.note, vehicle_days.note),
    -- changed readings go back for approval (the CEO's own change keeps its decision)
    status = case when is_admin() then vehicle_days.status else 'pending' end,
    approved_km = case when is_admin() then vehicle_days.approved_km else null end,
    rate = case when is_admin() then vehicle_days.rate else null end;
end;$$;
revoke execute on function _vehicle_day_save(uuid, date, text, numeric, numeric, boolean, text, text, text, text) from public, anon, authenticated;

-- ── Morning: the vehicle and the starting reading with its photo, after the first clock-in ──
create or replace function vehicle_day_start(p_vehicle text, p_start numeric default null, p_photo text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_today date := (now() at time zone 'Asia/Kolkata')::date; v_old vehicle_days%rowtype;
        v_prev vehicle_days%rowtype; v_flags text[] := array[]::text[];
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in again.'; end if;
  if not exists (select 1 from profiles where id = auth.uid() and vehicle_km) then
    raise exception 'Vehicle km is not switched on for you. Ask the CEO.';
  end if;
  if p_vehicle is null or p_vehicle not in ('petrol', 'ev', 'none') then
    raise exception 'Choose the vehicle you are using today: Petrol, Electric, or No own vehicle today.';
  end if;
  if not exists (select 1 from attendance where employee_id = auth.uid() and date = v_today and clock_in_time is not null) then
    raise exception 'Clock in first, then enter the morning reading.';
  end if;
  select * into v_old from vehicle_days where employee_id = auth.uid() and day = v_today for update;
  if found and (v_old.end_km is not null or v_old.status <> 'pending') then
    raise exception 'Today''s km are already entered.';
  end if;
  if p_vehicle <> 'none' then
    if p_photo is null then raise exception 'Take a photo of the odometer.'; end if;
    if _odo_photo_at(auth.uid(), p_photo) is null then raise exception 'The odometer photo was not found. Take it again.'; end if;
    if p_start is null or p_start < 0 or p_start > 9999999 then raise exception 'Enter the odometer reading.'; end if;
    select * into v_prev from vehicle_days
     where employee_id = auth.uid() and day < v_today and vehicle = p_vehicle and end_km is not null
     order by day desc limit 1;
    if found and p_start < v_prev.end_km then
      v_flags := v_flags || ('Start ' || trim_scale(p_start) || ' is below the last reading ' || trim_scale(v_prev.end_km)
                 || ' (' || to_char(v_prev.day, 'DD Mon') || ')');
    end if;
    v_flags := array_remove(v_flags || _odo_photo_flag(p_photo, p_start, 'Start'), null);
  end if;
  insert into vehicle_days (employee_id, day, vehicle, start_km, end_km, entered_by, flags, start_photo)
  values (auth.uid(), v_today, p_vehicle, case when p_vehicle = 'none' then null else round(p_start, 1) end, null,
          auth.uid(), nullif(array_to_string(v_flags, '; '), ''), case when p_vehicle = 'none' then null else p_photo end)
  on conflict (employee_id, day) do update set
    vehicle = excluded.vehicle, start_km = excluded.start_km, end_km = null, start_photo = excluded.start_photo,
    end_photo = null, entered_at = now(), entered_by = excluded.entered_by, flags = excluded.flags;
end;$$;
revoke execute on function vehicle_day_start(text, numeric, text) from public, anon;
grant execute on function vehicle_day_start(text, numeric, text) to authenticated;

-- ── Clock-out: as in vehicle_km_v1.sql, plus the photos (required for Petrol / Electric) ──
drop function if exists attendance_clock_out(uuid, text, double precision, double precision, double precision, text, boolean, text, numeric, numeric);
create or replace function attendance_clock_out(
  p_device uuid, p_secret text, p_lat double precision, p_lng double precision, p_accuracy double precision, p_address text,
  p_last boolean default null, p_vehicle text default null, p_odo_start numeric default null, p_odo_end numeric default null,
  p_start_photo text default null, p_end_photo text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare rec attendance%rowtype; v_km boolean; v_day vehicle_days%rowtype; v_start numeric; v_sp text;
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
    select * into v_day from vehicle_days where employee_id = auth.uid() and day = rec.date;
    if p_vehicle in ('petrol', 'ev') then
      -- the morning reading and photo, unless they are given now (morning step missed, or a different vehicle)
      v_start := coalesce(p_odo_start, case when v_day.vehicle = p_vehicle then v_day.start_km end);
      v_sp := coalesce(p_start_photo, case when v_day.vehicle = p_vehicle then v_day.start_photo end);
      if v_sp is null then raise exception 'Take a photo of the odometer for the morning reading too.'; end if;
      if p_end_photo is null then raise exception 'Take a photo of the odometer now.'; end if;
    end if;
    perform _vehicle_day_save(auth.uid(), rec.date, p_vehicle, v_start, p_odo_end, false, null, p_start_photo, p_end_photo,
      case when p_start_photo is not null and p_vehicle in ('petrol', 'ev') then 'Morning photo taken at clock-out' end);
  end if;
  update attendance set clock_out_time = now(), clock_out_lat = p_lat, clock_out_lng = p_lng,
         clock_out_accuracy_m = p_accuracy, clock_out_address = left(p_address, 500)
    where id = rec.id;
  return rec.id;
end;$$;
revoke all on function attendance_clock_out(uuid, text, double precision, double precision, double precision, text, boolean, text, numeric, numeric, text, text) from public, anon;
grant execute on function attendance_clock_out(uuid, text, double precision, double precision, double precision, text, boolean, text, numeric, numeric, text, text) to authenticated;

-- ── Late entry / CEO: unchanged rules, through the new save ──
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
    if p_day = v_today then raise exception 'Enter today''s km at your last clock-out, with the odometer photo.'; end if;
  end if;
  if not exists (select 1 from attendance where employee_id = v_emp and date = p_day and clock_in_time is not null) then
    raise exception 'There is no attendance on % to add km to.', to_char(p_day, 'DD Mon');
  end if;
  perform _vehicle_day_save(v_emp, p_day, p_vehicle, p_start, p_end, not is_admin(), p_note, null, null,
    case when not is_admin() and p_vehicle <> 'none' then 'Entered later, no end photo' end);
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

-- ── CEO decisions: a day with only the morning reading cannot be approved yet ──
create or replace function vehicle_day_decide(p_employee uuid, p_day date, p_status text, p_km numeric default null, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v vehicle_days%rowtype; who text;
begin
  if not is_admin() then raise exception 'Only the CEO approves vehicle km.'; end if;
  select * into v from vehicle_days where employee_id = p_employee and day = p_day for update;
  if not found then raise exception 'No readings for that day.'; end if;
  if p_status = 'approved' then
    if v.vehicle <> 'none' and v.end_km is null then raise exception 'There is no end reading for that day yet.'; end if;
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

-- ── Report: as before, plus the photos and what the AI read; a day with only the morning reading is not done ──
drop function if exists vehicle_km_days(date, date);
create or replace function vehicle_km_days(p_from date, p_to date)
returns table (employee_id uuid, full_name text, designation text, day date, sessions int,
               first_in timestamptz, last_out timestamptz, open_session boolean,
               vehicle text, start_km numeric, end_km numeric, km numeric, gps_km numeric,
               status text, approved_km numeric, rate numeric, amount numeric,
               entered_late boolean, flags text, note text,
               start_photo text, end_photo text, start_read numeric, end_read numeric)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare v_team boolean := can_view_team_attendance();
        v_today date := (now() at time zone 'Asia/Kolkata')::date;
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
         case when v.employee_id is null or (v.vehicle <> 'none' and v.end_km is null)
              then (case when x.d = v_today then 'not_yet' else 'missing' end) else v.status end,
         v.approved_km,
         coalesce(v.rate, vehicle_rate(v.vehicle)),
         round(case when v.status = 'rejected' then 0
                    else coalesce(v.approved_km, v.km) * coalesce(v.rate, vehicle_rate(v.vehicle)) end, 2),
         coalesce(v.entered_late, false), v.flags, v.note,
         v.start_photo, v.end_photo, rs.reading, re.reading
    from days x
    join ppl p on p.id = x.eid
    left join att t on t.eid = x.eid and t.d = x.d
    left join gps g on g.eid = x.eid and g.d = x.d
    left join vehicle_days v on v.employee_id = x.eid and v.day = x.d
    left join vehicle_odo_reads rs on rs.path = v.start_photo
    left join vehicle_odo_reads re on re.path = v.end_photo
   order by p.full_name, x.d;
end $$;
revoke execute on function vehicle_km_days(date, date) from public, anon;
grant execute on function vehicle_km_days(date, date) to authenticated;


-- Generated by docs/help-content/build-sql.mjs on 2026-12-27. Do not edit here: edit the Markdown and run it again.
-- Needs supabase/chatbot/001_help_tables.sql. Safe to run more than once.
-- 31 articles, 12 role guides; 21 still have <TO FILL> and stay unpublished.
begin;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('daily-routine-in-crm', 'en', 'policy', 'Your day in the CRM', $h$# Your day in the CRM

What the CRM expects every working day. What applies to you depends on your role:

1. **Clock In** on **Attendance** when you start, and **Clock Out** when you leave. Site crew clock in again at each site.
2. Check **My Tasks** and the **Dashboard**: work given to you, and for givers, tasks under **To confirm**.
3. Keep your tasks moving: **Doing** when you start, **Completion Notes** as you go, **Done** when finished.
4. Field work: fill in your **field job card** (**Add Daily Log** and the other tabs) on **Job Cards**.
5. Project officers and the Project Manager: keep the project's **milestones** up to date.
6. **Daily Report**: admin managers, Sr / Jr Admin Managers, Project Managers and office staff write one every day.
7. **Role Checklist**: the Sr Admin, Jr Admin, Project Manager and Office Assistant tick their daily checks with proof.

<TO FILL: start and end times for each role, and anything else expected every day.>$h$, array[]::text[], array[]::text[], array['daily routine', 'every day', 'start of day', 'end of day', 'what to do', 'தினமும்']::text[], true, 30, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('daily-report', 'en', 'screen_guide', 'Daily Report (DPR)', $h$# Daily Report (DPR)

Who writes one: admin managers, Sr / Jr Admin Managers, Project Managers, and staff whose designation is office assistant / office admin / project manager / Sr or Jr manager. The CEO can switch it on or off for anyone in **User Management**. Field crew do not write one; their day is planned in tasks.

1. Open **Daily Report**.
2. Fill in:
   - **Work done** (required, at least a line). **Your tasks for this day:** lists your tasks, and **Add them to “Work done”** copies them in.
   - **Calls, visits & follow-ups**
   - **Problems / pending**
   - **Plan for tomorrow** (required)
   - **Help needed**
3. Send it. A report can be written for today or yesterday only. After **8:00 PM** it is marked **Late**.
4. A reviewer either marks it **OK, reviewed**, which locks it, or uses **Send back to correct** with a comment. If it comes back, **Correct it and send again.**

Reviewers: the CEO always, plus anyone the CEO ticks. Otherwise the admin managers and Sr Admin Managers review automatically. Nobody reviews their own report. Sundays and approved full-day leave are never counted as missing.$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant']::text[], array['/staff/daily-report']::text[], array['daily report', 'DPR', 'report', 'work done', 'plan for tomorrow', 'late', 'review', 'send back']::text[], false, 31, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('role-checklist', 'en', 'screen_guide', 'Role Checklist', $h$# Role Checklist

For the four key roles: **Sr Admin cum Accounts Manager**, **Jr Admin Manager**, **Project Manager** and **Office Assistant**.

- **My role** lists your duties.
- The checklist lists what to do daily, weekly (on a set weekday) or monthly (by a set date), and the proof to show for each item.
- For each item mark **Done** (with proof), **Not applicable** or **Not done** (with the reason), then **Save checklist**. Entries can be made for today or yesterday only.
- A reviewer marks each entry OK or sends it back with a reason. An entry reviewed OK is locked.
- The CEO can reword, add, switch off or re-assign items, and decides who follows which role.$h$, array['ceo', 'super_admin', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant']::text[], array['/staff/role-work']::text[], array['role checklist', 'duties', 'my role', 'checks', 'proof', 'daily', 'weekly', 'monthly']::text[], false, 32, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('attendance', 'en', 'screen_guide', 'Attendance', $h$# Attendance

1. Open **Attendance** and press **Clock In**. The CRM records your location.
2. Press **Clock Out** when you leave. Going for lunch? Clock out, then clock in again at the office when you are back.
3. Site crew: **Clock in again when you reach the next site**.
4. Forgot to clock out yesterday? Use **Forgot to clock out**.

Clocking out without a location is allowed, but it is marked for the CEO to check.
<TO FILL: office hours, the late rule and the lunch time, as the CEO has set them.>$h$, array[]::text[], array['/staff/attendance']::text[], array['attendance', 'clock in', 'clock out', 'lunch', 'forgot to clock out', 'location', 'வருகை']::text[], false, 33, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('vehicle-km', 'en', 'task_howto', 'How to enter vehicle km with odometer photos', $h$# How to enter vehicle km with odometer photos

For staff the CEO has ticked **Vehicle km** in **User Management**. The km for the whole day are paid at the CEO's rate per km (one rate for petrol, one for electric), after the CEO approves the day. That trip is office → site → office.

**Every morning, after your first clock-in:**
1. **Attendance** shows **Vehicle km: morning reading (required)**.
2. Choose the vehicle you are using today: **Petrol**, **Electric**, or **No own vehicle**. Choose **No own vehicle** if you go in the company vehicle or with a colleague; nothing more is asked.
3. Press **Take odometer photo**. The phone camera opens: photograph the odometer so the total (ODO) number is clear, not the trip meter.
4. The CRM reads the number from the photo and fills it in. Check it matches the odometer, and correct it if it does not.
5. Press **Save**.

**At the last clock-out of the day:**
1. Press **Clock Out**.
2. Field and Anywhere staff are asked **Is this your last clock-out today?**
   - Going on to another site? Press **No, going to the next site**. Nothing more is asked.
   - Office staff going for lunch: press **No, going for lunch**.
3. If it is your last clock-out, press **Yes, done for the day**.
4. Your morning reading is shown. Press **Take odometer photo** for the odometer now, and check the number it reads. The screen shows the km for today.
5. Press **Clock Out**. The photo and reading are required: you cannot clock out without them.
- Used a different vehicle in the afternoon? Press **I used a different vehicle** and enter both readings with photos.
- Missed the morning photo? You are asked for both photos at clock-out, and the CEO sees that the morning photo was taken late.

**Tips for a good photo:** hold the phone steady, avoid glare on the display, and make sure the whole ODO number is in the photo.

**Forgot to mark your last clock-out?**
- **Attendance** shows **Vehicle km missing** for that day.
- Press **Enter km** to type the readings, for up to 7 days back. No photo is needed, but the day is marked "entered later".
- For older days, ask the CEO.

**Rules the CRM checks:**
- The reading now must be more than the starting reading.
- A day can have at most the CEO's limit (400 km to start with).
- A starting reading below your last reading is flagged for the CEO.
- A typed reading that differs from what the photo shows is flagged for the CEO.

The CEO sees each day with both photos and a GPS estimate next to it, and approves it, approves fewer km, or rejects it with a reason. If a day is rejected, you are told why.$h$, array[]::text[], array['/staff/attendance']::text[], array['vehicle', 'km', 'kilometre', 'odometer', 'reading', 'photo', 'camera', 'petrol', 'electric', 'EV', 'travel allowance', 'வாகனம்', 'கிலோமீட்டர்', 'மீட்டர்', 'புகைப்படம்']::text[], false, 34, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('leave', 'en', 'screen_guide', 'Applying for leave or permission', $h$# Applying for leave or permission

1. Open **Leave** and choose the kind of leave, or **Permission** for a few hours.
2. Pick the dates (or the times for a permission), write the reason and send it.
3. Approval has two levels: the Sr Admin Manager (or an admin manager) first, then the CEO. Nobody decides their own leave.

The leave rules (notice needed, paid days, medical certificate for sick leave) are set by the CEO in **Business rules**. <TO FILL: a short plain summary of the current rules, if staff should get it from the Guide.> For questions about your own leave balance or pay, ask the Sr Admin Manager.$h$, array[]::text[], array['/staff/leave']::text[], array['leave', 'permission', 'casual leave', 'sick leave', 'apply leave', 'approval', 'விடுப்பு']::text[], false, 34, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('glossary', 'en', 'glossary', 'Glossary: words used in the CRM', $h$# Glossary: words used in the CRM

The meanings are general solar and CRM terms. <TO FILL: Kannan to check the meanings and the Tamil.>

| Term | Meaning | Tamil (everyday) |
|---|---|---|
| Enquiry | A customer asking about solar. The first stage of a quotation | விசாரணை |
| Quotation | The price offer to the customer, approved by the CEO before sharing | விலைப்புள்ளி |
| HOT / COLD | How likely the customer is to buy soon. HOT is needed before a job card | HOT / COLD (வாய்ப்பு அதிகம் / குறைவு) |
| Numbered job card | The project created from an accepted quotation, with its job number and milestones | எண் இட்ட job card (project) |
| Field job card | One person's record of site work on a project: materials, daily log, manpower, expenses, tests | களப் பணி job card |
| Milestone | A step of the project from order to end of life, with planned and actual dates | படிநிலை |
| OVERDUE | Past the planned date and not done | தாமதம் |
| Task | A piece of work given to a person, with a day and priority | Task (வேலை) |
| To confirm | Done tasks waiting for the giver to check and close | உறுதிசெய்ய |
| Blocked | Stuck. Cannot go on until something is sorted out | தடை |
| WIP limit | The most tasks one person may have in Doing at once | ஒரே நேரத்தில் செய்யும் வேலை வரம்பு |
| DPR / Daily Report | The end-of-day report of managers and office staff | தினசரி அறிக்கை |
| kW / kWp | System size (kilowatt peak of the panels) | கிலோவாட் |
| DCR panel | Panels made in India with Indian cells (Domestic Content Requirement), needed for the PM Surya Ghar subsidy | DCR panel |
| On-grid | A system connected to the electricity board's grid, without batteries | On-grid |
| DISCOM | The electricity distribution company (the electricity department) | மின்சார வாரியம் |
| Net meter | The meter that counts power taken from and given to the grid | நெட் மீட்டர் |
| PM Surya Ghar | The central government's rooftop solar subsidy scheme for homes | PM Surya Ghar மானியத் திட்டம் |
| Subsidy | Government money paid back for a home system: central, plus a state part in Puducherry / Tamil Nadu | மானியம் |
| Commissioning | Switching the system on officially after tests and inspection | இயக்கத் தொடக்கம் |
| AMC | Annual Maintenance Contract: paid yearly servicing | ஆண்டு பராமரிப்பு ஒப்பந்தம் |
| LA | Lightning Arrester | மின்னல் தாங்கி |
| BOM | Bill of Materials: the list of items for the job | பொருள் பட்டியல் |
| NCR | Non-Conformance Report: a record of something not done to standard | குறைபாட்டு அறிக்கை |
| GST | Goods and Services Tax on the invoice | GST |
| Advance | The first payment that confirms the order | முன்பணம் |$h$, array[]::text[], array[]::text[], array['meaning', 'what is', 'glossary', 'term', 'அர்த்தம்', 'சொல்']::text[], true, 5, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-two-kinds', 'en', 'job_card', 'Numbered job card and field job card: how they fit together', $h$# Numbered job card and field job card

They are one continuous record of the same job:

- **Numbered job card**: the project itself, with its job number. It is created from the accepted quotation with **Create numbered job card**. It lives on **Projects & Milestones** and holds the customer and site details, the milestones, the commissioning checklist, payments and invoices. One per job.
- **Field job card**: one for each person working on that project, shown under the project as **Field job cards (team)** and on the **Job Cards** menu. It records the site work: materials issued, daily work logs, manpower, expenses, tests and completion notes.

Milestones say *where the job has got to*; field job cards say *what was done on site, by whom, with what*. Closing the project closes its field job cards.$h$, array[]::text[], array['/staff/job-cards', '/staff/projects']::text[], array['job card', 'field job card', 'numbered job card', 'job number', 'difference', 'which job card']::text[], true, 10, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-field', 'en', 'job_card', 'Field job card: what to fill at each stage', $h$# Field job card: what to fill at each stage

Screen: **Job Cards** → open the card. The bar at the top shows nine stages: **Approved → Generated → Materials → Install → Manpower → Expenses → Testing → Completion → Closed**. Press a stage to open its tab.

Who sees a card: the person it belongs to, managers and the Project Manager. Only **managers and the Project Manager** see **Next Stage →** and **Close & Sign Off Job Card**. Entries can be added while the card is **ACTIVE**.

## Materials: Add Material
| Field | Required | Notes |
|---|---|---|
| **Item Name** | Yes | Panel, Inverter, Battery (48V), Structure, DC Cable, AC Cable, Earth Cable, LA (Lightning Arrester), DCDB, Conduits, Transport, Civil Block, Installation Charge, Other (Custom) |
| **Custom Item Name** | Yes, for Other (Custom) | |
| **No. of Panels**, **Watts per Panel (Wp)**, **Price per Wp (₹)** | Yes, for Panel | Quantity and cost are worked out from these |
| **Quantity** and unit | Yes | |
| **Unit Cost (₹)**, **Supplier**, **Serial / Batch No.**, **Issue Date**, **Notes** | No | |

## Install: Add Daily Log
| Field | Required | Notes |
|---|---|---|
| **Date**, **Time** | No | Today and now by default |
| **Hours** | No | Added to the card's **Total Hours** |
| **Work Done Today** | **Yes** | What was done on site today |
| **Materials Used**, **Observations / Issues** | No | |
| **Site Photos** | No | |

## Manpower: Add Entry
**Worker**, **Date**, **Check In**, **Check Out**, **Hours Worked** (required), **Role**, **Work Summary**.

## Expenses
**Category** (Travel, Tools & Equipment, Safety Equipment, Miscellaneous Supplies, Food & Accommodation, Permits & Inspections, Subcontractor, Equipment Rental, Other), **Amount (₹)** (required), **Description** (required), **Date**, **Vendor**, **Receipt Photo**. Only the CEO or Admin manager can approve an expense.

## Testing
**Test Type** (required: String Test (Voc/Isc), Inverter Power-On, Earthing/Grounding, Load Test, Insulation Resistance, Polarity Check, Grid Synchronisation, Visual Inspection, Performance Test …), **Result** (required: Pass / Fail / Conditional), **Measured Value**, **Expected Value**, **Test Date**, **Notes**, **Test Photos**.

## Completion
**Completion Notes & Remarks**: final notes, remarks and anything pending for handover. Press save to keep them.
<TO FILL: the **Completion Checklist** ticks on this tab are not saved yet. Fix them in the CRM, or tell staff not to rely on them.>

## Closed
A manager or the Project Manager presses **Close & Sign Off Job Card**. The card shows **Job Card Closed** with the sign-off time. Closing the project also closes it.$h$, array[]::text[], array['/staff/job-cards']::text[], array['field job card', 'materials', 'daily log', 'work log', 'manpower', 'expenses', 'testing', 'completion', 'sign off', 'stage', 'photos']::text[], true, 11, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-numbered', 'en', 'job_card', 'Numbered job card: the project page', $h$# Numbered job card: the project page

Screen: **Projects & Milestones** → open the project.

Who can see a project: managers, the Project Manager, the project's appointed officer, the people on its team, the sales person on its quotation, and people with invoice access.

What is on the page, top to bottom:
1. **This project has no numbered job card yet** (managers only, for projects started before the CRM). Fill in what you know, and the CRM issues the job card and marks the milestones already finished.
2. The project's details: system, order value, customer, site.
3. **Closing the job card**: what is still needed before the project can be completed. See *Closing the job card*.
4. **Cradle-to-grave milestones**. See *Numbered job card: the milestones*.
5. **Commissioning checklist**: for the team and the officer.
6. Critical path, Quality (inspections and NCRs), Job costing (for people with access), invoices and the **Payment schedule** (managers and invoice access).
7. **Field job cards (team)**.

Customer name, mobile, address, capacity, start date, target commissioning, status and notes can be changed by managers, the officer and the Project Manager. Press **Save** after changing them.$h$, array[]::text[], array['/staff/projects']::text[], array['project page', 'numbered job card', 'customer details', 'commissioning checklist', 'payment schedule', 'invoice', 'quality', 'critical path', 'costing']::text[], false, 12, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-dashboard', 'en', 'screen_guide', 'Screen: Dashboard', $h$# Screen: Dashboard (**Home**)
Your day at a glance: clock-in status, your work and alerts. Managers also see the team's leave and the business target.
Who uses it: everyone.$h$, array[]::text[], array['/staff/dashboard']::text[], array['dashboard', 'home', 'today']::text[], false, 50, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-tasks', 'en', 'screen_guide', 'Screen: My Tasks', $h$# Screen: My Tasks
Work given to you, and for givers, work you gave.
- **List** / **Board** views for everyone. **Day plan** and **Flow** for people who give tasks.
- Tabs: **To confirm** (givers, when something is waiting), **pending**, **in progress**, **completed**, **all**.
- Filters: which work (tasks, quotation work or both) and whose tasks.
- **Assign Task**: for people who give tasks.
See: *How to create and assign a task*, *How to update your task every day*, *How to finish a task*.$h$, array[]::text[], array['/staff/tasks']::text[], array['my tasks', 'tasks', 'board', 'list', 'day plan', 'flow']::text[], false, 51, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-quotations', 'en', 'screen_guide', 'Screen: Quotations', $h$# Screen: Quotations
Enquiry → site visit → quotation → CEO approval → customer → follow-up (hot / cold) → accepted → job card.
- Everyone sees the quotations they are assigned to. Managers, Sr / Jr Admin Managers and people with quotation access see all.
- Other parts: the board of stages, **Log phone enquiry**, a new quotation, and duplicates.
See: *Enquiry to job card*.$h$, array[]::text[], array['/staff/quotations', '/staff/quotations/board', '/staff/quotations/new', '/staff/quotations/enquiry', '/staff/quotations/duplicates']::text[], array['quotations', 'enquiry', 'new quotation', 'board', 'duplicates', 'log phone enquiry']::text[], false, 52, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-projects', 'en', 'screen_guide', 'Screen: Projects & Milestones', $h$# Screen: Projects & Milestones
Numbered job cards from accepted, hot quotations, tracked from order to end of life. Open a project for its milestones, closing list, commissioning checklist and field job cards.
See: *Numbered job card: the project page*, *Numbered job card: the milestones*, *Closing the job card*.$h$, array[]::text[], array['/staff/projects', '/staff/projects/ongoing']::text[], array['projects', 'milestones', 'numbered job card', 'ongoing']::text[], false, 53, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-job-cards', 'en', 'screen_guide', 'Screen: Job Cards', $h$# Screen: Job Cards
Field job cards. Staff see their own; managers and the Project Manager see everyone's. Open a card to record materials, daily logs, manpower, expenses, tests and completion.
See: *Field job card: what to fill at each stage*.$h$, array[]::text[], array['/staff/job-cards']::text[], array['job cards', 'field job card', 'my job cards']::text[], false, 54, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-service', 'en', 'screen_guide', 'Screen: Service & AMC', $h$# Screen: Service & AMC
Service jobs and maintenance contracts (AMC) for installed systems.
<TO FILL: how a complaint is logged, who is given the service job, how it is closed.>$h$, array[]::text[], array['/staff/service']::text[], array['service', 'AMC', 'maintenance contract', 'complaint', 'service ticket']::text[], false, 55, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-planning', 'en', 'screen_guide', 'Screen: Weekly planning', $h$# Screen: Weekly planning
Last Planner: look ahead, clear constraints, promise only what can be done, and learn from what was not.
<TO FILL: who plans, and on which day of the week.>$h$, array[]::text[], array['/staff/planning']::text[], array['weekly planning', 'last planner', 'constraints', 'commitments']::text[], false, 56, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-quality', 'en', 'screen_guide', 'Screen: Quality', $h$# Screen: Quality
Inspect, record what went wrong (NCR), fix the root cause, and check that it worked. Inspections and NCRs also show on each project page.
<TO FILL: who inspects, and at which stages.>$h$, array[]::text[], array['/staff/quality']::text[], array['quality', 'inspection', 'NCR', 'ISO 9001', 'non-conformance']::text[], false, 57, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-improve', 'en', 'screen_guide', 'Screen: Improve', $h$# Screen: Improve
Kaizen: small improvements by everyone. Post an idea and vote on others. Also on this screen: **RACI** (who does what in each process) and **Bottlenecks** (where work waits).$h$, array[]::text[], array['/staff/improve']::text[], array['improve', 'kaizen', 'idea', 'RACI', 'bottleneck', 'suggestion']::text[], false, 58, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-manage', 'en', 'screen_guide', 'Screens for managers (Manage menu)', $h$# Screens for managers (Manage menu)
| Menu item | What it is for | Who sees it |
|---|---|---|
| **Control room** | What is stuck today: fix from the top down | Managers |
| **Website chats** | Chats from the public website | Managers, Sr Admin Manager |
| **Sales insights** | Where enquiries come from, where they drop out and why | Managers, BDM |
| **Pipeline review** | Weekly review, weighted forecast, win rate, deal size and sales velocity | Managers, BDM |
| **Money & subsidy** | What customers owe, and where net-meter and subsidy files are waiting | Managers |
| **Job costing** | Budget against actual cost and earned value on every job card, before GST | People with "prices and margin" access |
| **Invoices & GST** | Monthly invoice register for accounts and the GST return | Managers, people with invoice access |
| **Referrals & groups** | New customers through the ones you already have | Managers |$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'bdm']::text[], array['/staff/control', '/staff/website-chats', '/staff/insights', '/staff/pipeline', '/staff/money', '/staff/costing', '/staff/invoices', '/staff/growth', '/staff/receipts']::text[], array['control room', 'website chats', 'sales insights', 'pipeline review', 'money', 'subsidy', 'job costing', 'invoices', 'GST', 'referrals', 'receipts']::text[], false, 59, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-admin', 'en', 'screen_guide', 'Screens for the CEO (Admin menu)', $h$# Screens for the CEO (Admin menu)
| Menu item | What it is for |
|---|---|
| **Admin Dashboard** | Operations overview |
| **User Management** | Approve registrations and manage each person's access (levels, quotation / invoice / price access, Daily Report, monitor and more) |
| **All Projects** | Create and manage projects |
| **Price List** | Supplier purchase prices used to price every quotation. The CEO and people the CEO allows. |
| **Pricing Settings** | Rates for the automatic quotation estimate |
| **Reports** | Reports |
| **Business rules** | Your decisions, written once, applied every time |
| **Super Admin activity** | Every change made by a Super Admin. CEO only. |$h$, array['ceo', 'super_admin']::text[], array['/staff/admin', '/staff/admin/users', '/staff/admin/projects', '/staff/admin/pricing', '/staff/admin/reports', '/staff/admin/rules', '/staff/admin/super-activity', '/staff/price-list']::text[], array['admin', 'user management', 'price list', 'pricing', 'reports', 'business rules', 'super admin']::text[], false, 60, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-profile', 'en', 'screen_guide', 'Screen: My profile', $h$# Screen: My profile
Your details and photo, and the **Language** choice (**English** / **தமிழ்**). The language switch is also at the bottom of the menu.$h$, array[]::text[], array['/staff/profile']::text[], array['profile', 'photo', 'language', 'tamil', 'english', 'password']::text[], false, 61, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-create-assign', 'en', 'task_howto', 'How to create and assign a task', $h$# How to create and assign a task

Who can give tasks:

| Who | May give tasks to |
|---|---|
| CEO, Admin manager, Sr Admin Manager | Anyone active |
| Jr Admin Manager, Project Manager | Anyone except a Sr Admin Manager |
| Business Development Manager | The sales team, people the CEO ticked as "BDM's team", and themselves |

Other staff cannot create tasks. They receive them.

1. Open **My Tasks**.
2. Press **Assign Task**. The **Create & Assign Task** form opens.
3. Type the **Task title** (required) and, if useful, a **Description (optional)**.
4. Under **Assign to**, tick one or more people. Each person gets their own copy, and people given the same task on the same day see each other under **Your team today**.
5. Choose **Link to project…** if the work is for a job, the **Priority** (**High**, **Medium** or **Low**) and the **Day**.
6. For site crew (technicians, helpers, electricians, site engineers …), **Start**, **End** and **Site / location** are required. The site can be left out when a project is chosen. The CRM refuses to book a person for two tasks at the same time.
7. Press the create button. The task starts in **To do** (pending), and each person is notified.$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'bdm']::text[], array['/staff/tasks']::text[], array['create task', 'assign task', 'new task', 'give work', 'allocate', 'team task', 'Assign Task']::text[], true, 20, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-daily-update', 'en', 'task_howto', 'How to update your task every day', $h$# How to update your task every day

1. Open **My Tasks**. Use the **List** view, or the **Board** view to drag cards.
2. Open the task card. Under **Update Status**, press **in progress** when you start.
3. Write what you did in **Completion Notes** and press **Save Notes**. Notes can be added once the task is in progress, in review or completed.
4. If you are stuck, flag it **Blocked?** on the **Board** and say what is blocking it. The person who gave the task is told at once, and blocked cards go to the top.

Good to know:
- Each person can have only a few tasks in **Doing** at once (3 unless the CEO changes it). Finish one, or move it on, before starting another.
- A card that stays in the same column for days turns amber.
- The person doing a task can change its status, notes and blocked flag. The title, people, dates and priority are changed by the person who gave it.
- <TO FILL: when staff should update their tasks each day, e.g. before 6 PM, and what a good update says.>$h$, array[]::text[], array['/staff/tasks']::text[], array['update task', 'daily update', 'progress', 'notes', 'blocked', 'board', 'doing', 'Completion Notes']::text[], true, 21, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-finish-close', 'en', 'task_howto', 'How to finish a task, and how the giver confirms and closes it', $h$# How to finish a task, and how the giver confirms and closes it

**The person doing the task**
1. When the work is finished, open the task and press **completed** under **Update Status**, or move the card to **Done** on the **Board**.
2. Write what was done in **Completion Notes** and press **Save Notes**.
3. The task now shows **Waiting for confirmation**, and the person who gave it is told.
4. If they send it back, it returns to **To do** with **Sent back:** and the reason. Do the remaining work and mark it Done again.
5. Once it is confirmed it shows **🔒 Closed** and can no longer be changed. Ask the person who gave it if it needs to be reopened.

If you want the giver to look at your work *before* you finish, move the task to **Review**. They are told.

**The person who gave the task** (or the CEO / Admin manager)
1. Open **My Tasks**. Tasks waiting for you appear under the **To confirm** tab. You also get a "Task done: please confirm" alert.
2. Open the task and check the work and its **Completion Notes**.
3. Press **✓ Confirm & close**. Or press **↩ Send back** and write what still needs to be done; the person doing it is told.
4. For a team task, **Confirm & close** closes every copy that is waiting.

A task the giver marks Done themselves, or a task nobody gave (your own), closes straight away.$h$, array[]::text[], array['/staff/tasks']::text[], array['finish task', 'complete task', 'done', 'close task', 'confirm', 'send back', 'review', 'To confirm', 'Confirm & close']::text[], true, 22, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-status-meanings', 'en', 'task_howto', 'What each task status means', $h$# What each task status means

| On the Board | Status | Meaning | Who sets it |
|---|---|---|---|
| **To do** | pending | Given, not started | Every new task starts here |
| **Doing** | in progress | Being worked on | The person doing it |
| **Review** | review | The giver should look before it is finished | The person doing it (the giver is told) |
| **Done** + **Waiting for confirmation** | completed | Finished, waiting for the giver | The person doing it |
| **Done** + **🔒 Closed** | completed, confirmed | Checked and closed by the giver | The giver, CEO or Admin manager |
| (not on the board) | cancelled | Not needed any more | The giver or a manager |

**Blocked** is a flag on top of any status, with a reason. **Sent back** means the giver returned it to To do with what is still needed.$h$, array[]::text[], array['/staff/tasks']::text[], array['status', 'pending', 'in progress', 'review', 'completed', 'cancelled', 'to do', 'doing', 'done', 'closed']::text[], true, 23, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-delete-restore', 'en', 'task_howto', 'Deleting and bringing back a task', $h$# Deleting and bringing back a task

Only the CEO can delete tasks.
1. Open the task and press **Delete task**, or use the bin icon. To delete several at once, choose them first.
2. Deleted tasks can be brought back from **Recently deleted** for 30 days with **Restore**. The person it was given to is told.$h$, array['ceo']::text[], array['/staff/tasks']::text[], array['delete task', 'restore task', 'recently deleted', 'undo']::text[], false, 24, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-overview', 'en', 'workflow', 'The whole journey, from enquiry to service', $h$# The whole journey, from enquiry to service

Every customer's job moves through the CRM in one continuous line. Each step hands over to the next:

1. **Enquiry**: a new row on **Quotations** with status **New enquiry**. It comes from the website, from **Log phone enquiry**, or from sales staff.
2. **Quotation**: a manager gives out the three jobs. The quotation is prepared, approved by the CEO, shared with the customer and followed up until the customer accepts. See *Enquiry to job card*.
3. **Numbered job card**: a manager presses **Create numbered job card** on the accepted quotation. This creates the project with its job number and the cradle-to-grave milestones, on **Projects & Milestones**.
4. **Milestones**: the project's officer, the Project Manager and the managers update each milestone (status, planned and actual dates, note) from order confirmation to warranty registration. See *Numbered job card: milestones*.
5. **Field job cards**: each person who works on the site has a field job card under the project, on **Job Cards**. Materials issued, daily work logs, manpower, expenses and tests are recorded there. See *Field job card*.
6. **Closing**: the project can be set to **Completed** only when everything on the **Closing the job card** list is recorded. Closing the project also closes the team's field job cards.
7. **Service life**: first service, maintenance contract (**Service & AMC**) and end of life stay open after closing.

**Tasks** (on **My Tasks**) can be given at any step for any piece of work, linked to the project with **Link to project…**.$h$, array[]::text[], array[]::text[], array['process', 'flow', 'enquiry', 'quotation', 'job card', 'milestones', 'handover', 'workflow', 'செயல்முறை']::text[], true, 1, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-enquiry-to-job-card', 'en', 'workflow', 'Enquiry to job card (quotation stages)', $h$# Enquiry to job card (quotation stages)

Screen: **Quotations**. Each quotation shows its step at the top: **Site visit → Quotation → CEO approval → Shared with customer → Follow-up · hot / cold → Customer accepts → Numbered job card → Milestones**.

| Step | Status on screen | Who does it |
|---|---|---|
| 1 | **New enquiry** | Website, **Log phone enquiry**, or sales staff |
| 2 | **Sales review** / **Site details pending** | A manager (CEO, Admin manager, Sr / Jr Admin Manager) gives out the three jobs: **Site visit & customer meeting**, **Prepares the quotation**, **Follows up with the customer** |
| 3 | **Site visit scheduled** → **Site visit done** | Managers schedule it. The site-visit person or the preparer records the visit. |
| 4 | **Technical review** / **Draft** / **More info requested** | The person preparing the quotation edits it and submits it |
| 5 | **Waiting for CEO approval** | **CEO only**: approve, send back, or reject (**Rejected**) |
| 6 | **Approved — ready to share** | The preparer or the follow-up person shares it with the customer |
| 7 | **With customer** | Follow-ups, marking the lead **HOT** or **COLD**, then **accepted** or **lost** (**Lost / cancelled**) |
| 8 | **Accepted by customer** / **Advance pending** | — |
| 9 | **Job card created** | A manager presses **Create numbered job card** |

Rules the CRM checks:
- **Create numbered job card** works only when the customer has accepted **and** the quotation is marked **HOT**.
- Follow-ups are suggested 1, 3, 7, 14 and 30 days after sharing. HOT suggests the next contact tomorrow; COLD suggests in a week.
- After approval the preparer can **revise** the quotation. Managers can **reopen** a lost or rejected one.
- Deleting a wrong or duplicate quotation is for the CEO, or people the CEO gave "Quotations: edit & delete", and only while no job card exists.$h$, array[]::text[], array['/staff/quotations', '/staff/quotations/board', '/staff/quotations/new', '/staff/quotations/enquiry']::text[], array['quotation', 'enquiry', 'lead', 'site visit', 'CEO approval', 'hot', 'cold', 'follow-up', 'customer accepted', 'convert', 'மதிப்பீடு']::text[], true, 2, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-milestones', 'en', 'workflow', 'Numbered job card: the milestones', $h$# Numbered job card: the milestones

Screen: **Projects & Milestones** → open the project → **Cradle-to-grave milestones**.

Who can update: managers (CEO, Admin manager), the project's appointed officer and the Project Manager. Everyone else sees them read-only.

Each milestone has **Status**, **Planned**, **Actual** and **Note**. Status is one of **Not started**, **In progress**, **Done**, **Blocked** or **Not applicable**. A milestone past its planned date and not Done shows **OVERDUE**.

To update:
1. Change the **Status**, the **Planned** or **Actual** date, or the **Note** of each milestone.
2. Press **Save** at the bottom. It shows how many changes are waiting, e.g. **Save (3)**.
3. Any milestone that was not saved shows **Not saved:** with the reason.

The milestones, in order:

| Phase | Milestones |
|---|---|
| Order & approvals | Order confirmed, advance received · Detailed site survey & shadow analysis · Engineering design & BOM frozen · PM Surya Ghar application (subsidy jobs) · DISCOM feasibility / metering application |
| Procurement & installation | Materials ordered · Materials delivered at site · Mounting structure erected · Panels installed · Inverter, cabling, earthing & LA · Pre-commissioning tests |
| Grid connection | Work completion report & DISCOM inspection · Net meter installed & grid synchronised · Commissioning certificate issued |
| Subsidy | Subsidy claim submitted · Central subsidy credited · State subsidy claimed & credited |
| Handover | Final payment received · Handover to customer · Warranties registered |
| Service life | First maintenance visit · Maintenance contract running |
| End of life | Decommissioning / recycling |

**Not applicable** needs a reason in the **Note** before the project can be closed. Subsidy milestones on a non-subsidy job are the exception.$h$, array[]::text[], array['/staff/projects']::text[], array['milestone', 'project', 'numbered job card', 'job number', 'overdue', 'PM Surya Ghar', 'DISCOM', 'net meter', 'commissioning', 'subsidy', 'handover']::text[], true, 3, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-closing', 'en', 'workflow', 'Closing the job card (project)', $h$# Closing the job card (project)

On the project page, the **Closing the job card** box lists what is still needed. The **Project status** can be set to **Completed** only when the list is empty:

- **Customer name**, **Customer mobile number**, **Site address**, **System capacity (kWp)** and **Start date** are filled in.
- Every milestone is **Done**, or **Not applicable** with a reason in the note. **First maintenance visit**, **Maintenance contract running** and **Decommissioning / recycling** are not needed for closing.
- The **Commissioning checklist** is completed.
- No payment is still due on the payment schedule (each one paid or waived).

When the list is empty, set **Project status** to **Completed** and press **Save**. The team's field job cards close with it.$h$, array[]::text[], array['/staff/projects']::text[], array['close', 'completed', 'closure', 'handover', 'finish project', 'மூடு']::text[], false, 4, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('admin_manager', 'en', 'Admin manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Admin manager
How the CRM recognises this role: profiles.role = task_manager.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Gives tasks to anyone active and sees everyone's tasks. Can confirm and close any finished task.
- Sees every quotation, gives out the three quotation jobs, and creates the numbered job card.
- Updates every project's milestones; sees and moves every field job card; approves expenses.
- Writes a Daily Report and reviews the team's. First level of leave approval when no Sr Admin Manager is active.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('bdm', 'en', 'Business Development Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Business Development Manager
How the CRM recognises this role: allocation level bdm.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Gives tasks to the sales team (Sales Executive, BDE, Marketing, Telecaller …), to people the CEO ticked as "BDM's team", and to themselves.
- Sees every quotation, **Sales insights** and **Pipeline review**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('ceo', 'en', 'CEO', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: CEO
How the CRM recognises this role: profiles.role = admin (not Super Admin).
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Everything in the CRM, including the Admin menu, User Management, Business rules and Super Admin activity.
- The only one who approves, sends back or rejects quotations (**Waiting for CEO approval**).
- Deletes and restores tasks. Second level of leave approval.
- Reviews Daily Reports and Role Checklists, and decides who follows which role.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('field_crew', 'en', 'Site crew (technician, helper, electrician, installer, site engineer …)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Site crew (technician, helper, electrician, installer, site engineer …)
How the CRM recognises this role: designation matches technician, helper, electrician, wireman, installer, fitter, welder, plumber, site engineer or site supervisor.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks with a day, start and end time and a site; updates and finishes them.
- Records site work on their **field job card**: materials, **Add Daily Log**, manpower, expenses, tests and completion notes.
- Clocks in at each site. Does not write a Daily Report.
- Sees the projects they are on, but cannot change milestones unless they are the project's officer.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('intern', 'en', 'Intern', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Intern
How the CRM recognises this role: Intern ticked in User Management.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('jr_admin', 'en', 'Jr Admin Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Jr Admin Manager
How the CRM recognises this role: allocation level junior, or designation Jr Admin.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone except a Sr Admin Manager and sees everyone's tasks.
- Sees every quotation and gives out quotation work.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('office_assistant', 'en', 'Office Assistant', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Office Assistant
How the CRM recognises this role: designation office assistant / office admin / office executive.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('project_manager', 'en', 'Project Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Project Manager
How the CRM recognises this role: allocation level project, or designation Project Manager.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone except a Sr Admin Manager (site crew, Jr Admin Managers, office staff and the rest), and can keep work for themselves.
- Works on every project like its officer: updates milestones and project details.
- Sees every field job card, moves it with **Next Stage →** and signs it off with **Close & Sign Off Job Card**. Expenses are approved by the CEO or Admin manager.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('sales_staff', 'en', 'Sales staff (Sales Executive, BDE, Marketing, Telecaller …)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Sales staff (Sales Executive, BDE, Marketing, Telecaller …)
How the CRM recognises this role: designation matches sales, business development, BDE, marketing, telecaller or customer relations.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Works on the quotations they are assigned to: preparing, follow-ups, HOT / COLD, sharing and marking accepted or lost.
- Sees the projects that came from their quotations.
- Receives tasks from the BDM and managers.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('sr_admin', 'en', 'Sr Admin Manager (Sr Admin cum Accounts Manager)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Sr Admin Manager (Sr Admin cum Accounts Manager)
How the CRM recognises this role: allocation level senior, or designation Sr Admin / Senior Accounts.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone in the organisation and sees everyone's tasks.
- Sees every quotation and gives out quotation work. Sees **Website chats**.
- First level of leave approval. Reviews Daily Reports.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('staff', 'en', 'Staff', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Staff
How the CRM recognises this role: every other employee.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.
- Sees the quotations, projects and job cards they are part of.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('super_admin', 'en', 'Super Admin', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Super Admin
How the CRM recognises this role: role = admin with Super Admin ticked.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Every CEO power, except that a Super Admin cannot change the CEO.
- Every change a Super Admin makes is listed for the CEO in **Super Admin activity**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

commit;

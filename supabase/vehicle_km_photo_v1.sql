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

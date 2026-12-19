-- ═══════════════════════════════════════════════════════════════
-- attendance_manual_v1.sql
-- The CEO adds attendance for a day the person could not clock in or out (phone / GPS / app problem).
--   add_attendance(employee, day, clock-in, clock-out, where, project, status, reason, cancel_absence, excuse_late)
--   · CEO only (role admin). A reason is required (at least 5 characters).
--   · Today or up to 90 days back. Clock-in on that day; clock-out after it, at most 20 hours, not in the future;
--     the clock-out may be left empty only for today (set it later with "Set clock-out").
--   · Where: office (recorded at the office location, no GPS), site (project optional) or out on work.
--   · Status: present (full day) or half_day.
--   · No overlap with the person's other sessions. A forgotten open session (an earlier day, never clocked out)
--     only counts at its clock-in, so it no longer blocks later days. If the times overlap a session the SAME day
--     (clocked out or not), merge_open sets that session to the given times instead of adding a second one.
--   · Approved leave on that day blocks it (cancel the leave first). A recorded ABSENCE for just that day can be
--     cancelled in the same step (cancel_absence); an absence covering several days must be changed in Leave.
--   · Late mark: worked out as usual from the clock-in; excuse_late excuses it with the reason.
--     No "Late today" alert is sent for an added session (attendance_late_notify skips it).
--   · The session is marked "added by the CEO" (corrected_by / corrected_at / correction_note), the audit log
--     keeps it, and the person is told.
-- Needs attendance_correct_v1.sql, attendance_late_v1.sql, leave_cancel_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table attendance add column if not exists manual_entry boolean not null default false;

-- No "Late today" alert for a session the CEO added
create or replace function attendance_late_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare s jsonb := setting('office_hours'); who text; t text; g text;
begin
  if new.late_minutes <= 0 then return null; end if;
  if new.manual_entry then return null; end if;
  select full_name into who from profiles where id = new.employee_id;
  t := to_char(new.clock_in_time at time zone 'Asia/Kolkata', 'HH12:MI AM');
  g := to_char(office_hours_time('start', '09:40') + make_interval(mins => office_grace_minutes()), 'HH12:MI AM');
  if coalesce((s ->> 'notify_staff')::boolean, true) then
    insert into notifications (user_id, type, title, message, link)
    values (new.employee_id, 'attendance', 'Late today',
      'You clocked in at ' || t || ', ' || new.late_minutes || ' min after the office start time ('
        || to_char(office_hours_time('start', '09:40'), 'HH12:MI AM') || '; on time until ' || g || ').',
      '/staff/attendance');
  end if;
  if coalesce((s ->> 'notify_ceo')::boolean, true) then
    insert into notifications (user_id, type, title, message, link)
    select p.id, 'attendance', 'Late today: ' || coalesce(who, 'Staff'),
      coalesce(who, 'Staff') || ' clocked in at ' || t || ' (' || new.late_minutes || ' min late).',
      '/staff/attendance'
      from profiles p where p.role = 'admin' and p.status = 'active' and p.id <> new.employee_id;
  end if;
  return null;
end;$$;

drop function if exists add_attendance(uuid, date, timestamptz, timestamptz, text, uuid, text, text, boolean, boolean);
create or replace function add_attendance(p_employee uuid, p_day date, p_clock_in timestamptz, p_clock_out timestamptz,
  p_work_type text, p_project uuid, p_status text, p_reason text,
  p_cancel_absence boolean default false, p_excuse_late boolean default false, p_merge_open boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  today  date := (now() at time zone 'Asia/Kolkata')::date;
  why    text := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');
  emp    profiles%rowtype;
  off    office_locations%rowtype;
  clash  attendance%rowtype;
  lv     leaves%rowtype;
  r      attendance%rowtype;
  fmt    text := 'HH12:MI AM';
  v_out_s text;
  v_cancelled boolean := false;
  v_id   uuid;
  v_merge uuid;
begin
  if auth.uid() is null or not is_admin() then raise exception 'Only the CEO can add attendance for someone.'; end if;
  select * into emp from profiles where id = p_employee;
  if not found or emp.status <> 'active' then raise exception 'Staff member not found.'; end if;
  if emp.role = 'admin' then raise exception 'The CEO does not clock in.'; end if;
  if why is null or length(why) < 5 then raise exception 'Say why you are adding it (e.g. "Phone GPS not working, was at the office 9:30 to 6").'; end if;
  if p_day is null or p_day > today then raise exception 'Choose today or a past day.'; end if;
  if p_day < today - 90 then raise exception 'Attendance can be added only for the last 90 days.'; end if;
  if p_clock_in is null then raise exception 'Enter the clock-in time.'; end if;
  if (p_clock_in at time zone 'Asia/Kolkata')::date <> p_day then raise exception 'The clock-in must be on %.', to_char(p_day, 'DD Mon'); end if;
  if p_clock_in > now() then raise exception 'That time has not happened yet.'; end if;
  if p_clock_out is null and p_day <> today then raise exception 'Enter the clock-out time.'; end if;
  if p_clock_out is not null then
    if p_clock_out <= p_clock_in then raise exception 'The clock-out must be after the clock-in.'; end if;
    if p_clock_out > now() + interval '1 minute' then raise exception 'That clock-out time has not happened yet.'; end if;
    if p_clock_out - p_clock_in > interval '20 hours' then raise exception 'A session cannot be longer than 20 hours. Check the times.'; end if;
  end if;
  if coalesce(p_work_type, '') not in ('office', 'site', 'outside') then raise exception 'Choose where they worked: office, site or out on work.'; end if;
  if coalesce(p_status, '') not in ('present', 'half_day') then raise exception 'Choose full day or half day.'; end if;

  -- An open session runs till now only while it is current (today, or started under 8 hours ago);
  -- a forgotten one (never clocked out) only counts at its clock-in.
  select * into clash from attendance a
   where a.employee_id = p_employee and a.clock_in_time is not null
     and tstzrange(a.clock_in_time, coalesce(a.clock_out_time,
           case when a.date >= today or a.clock_in_time > now() - interval '8 hours'
                then greatest(now(), a.clock_in_time + interval '1 second') else a.clock_in_time + interval '1 minute' end))
         && tstzrange(p_clock_in, coalesce(p_clock_out, now() + interval '1 second'))
   order by a.clock_in_time limit 1;
  if found then
    if clash.date = p_day and p_clock_out is not null then
      -- The day already has a session there: with merge_open it takes the given times (a correction)
      if not coalesce(p_merge_open, false) then
        raise exception 'SAME DAY: % already has % → % on that day. Tick "Use these times for that session" to change it to % → %.',
          emp.full_name, to_char(clash.clock_in_time at time zone 'Asia/Kolkata', fmt),
          coalesce(to_char(clash.clock_out_time at time zone 'Asia/Kolkata', fmt), 'not clocked out'),
          to_char(p_clock_in at time zone 'Asia/Kolkata', fmt), to_char(p_clock_out at time zone 'Asia/Kolkata', fmt);
      end if;
      v_merge := clash.id;
      -- nothing else may overlap
      perform 1 from attendance a
       where a.employee_id = p_employee and a.id <> v_merge and a.clock_in_time is not null
         and tstzrange(a.clock_in_time, coalesce(a.clock_out_time, a.clock_in_time + interval '1 minute'))
             && tstzrange(p_clock_in, p_clock_out);
      if found then raise exception 'Those times also overlap another session that day. Correct the sessions one by one instead.'; end if;
    else
      raise exception 'That overlaps a session they already have on % (% → %). Correct that one instead.',
        to_char(clash.date, 'DD Mon'),
        to_char(clash.clock_in_time at time zone 'Asia/Kolkata', fmt),
        coalesce(to_char(clash.clock_out_time at time zone 'Asia/Kolkata', fmt), 'not clocked out');
    end if;
  end if;

  -- Leave on that day
  select * into lv from leaves
   where employee_id = p_employee and status in ('pending', 'sr_approved', 'approved') and type <> 'permission'
     and p_day between from_date and coalesce(to_date, from_date)
   order by (type = 'absence') desc limit 1;
  if found then
    if lv.type = 'absence' then
      if not coalesce(p_cancel_absence, false) then
        raise exception 'An absence is recorded for % on that day. Tick "Cancel the recorded absence" to replace it.', emp.full_name;
      end if;
      if lv.from_date <> lv.to_date then
        raise exception 'The recorded absence covers % to %. Change it in Leave first, then add the attendance.',
          to_char(lv.from_date, 'DD Mon'), to_char(lv.to_date, 'DD Mon');
      end if;
      update leaves set status = 'cancelled', cancelled_by = auth.uid(), cancelled_at = now(),
             cancel_reason = 'Was at work; attendance added by the CEO: ' || why
       where id = lv.id;
      v_cancelled := true;
    elsif coalesce(lv.duration, 'full') <> 'half' then
      raise exception '% has % leave on that day. Cancel the leave in Leave first if they actually worked.',
        emp.full_name, case lv.type when 'casual' then 'casual' when 'sick' then 'sick' when 'earned' then 'earned' else lv.type end;
    end if;
  end if;

  if v_merge is not null then
    -- Their own session that day (forgotten or not) takes the given times
    update attendance set clock_in_time = p_clock_in, clock_out_time = p_clock_out,
           attendance_status = p_status, manual_entry = true,
           corrected_at = now(), corrected_by = auth.uid(), correction_note = 'Set by the CEO: ' || why
     where id = v_merge;
    if coalesce(clash.session_no, 1) = 1 then perform attendance_recalc_late(p_employee, p_day); end if;
    v_id := v_merge;
  end if;

  if v_merge is null and p_work_type = 'office' then
    select * into off from office_locations where active order by created_at limit 1;
    if not found then raise exception 'The office location has not been set yet. Choose "site" or "out on work".'; end if;
  end if;

  -- The CEO's insert keeps the given day and times (attendance_guard); hours are worked out on the clock-out update
  if v_merge is null then
  insert into attendance (employee_id, date, work_type, project_id, purpose, purpose_note, clock_in_time,
                          clock_in_lat, clock_in_lng, clock_in_address, attendance_status, manual_entry,
                          corrected_at, corrected_by, correction_note)
  values (p_employee, p_day, p_work_type, case when p_work_type = 'site' then p_project end,
          case when p_work_type = 'outside' then 'other' end, case when p_work_type = 'outside' then why end,
          p_clock_in,
          case when p_work_type = 'office' then off.lat end, case when p_work_type = 'office' then off.lng end,
          'Added by the CEO', p_status, true, now(), auth.uid(), 'Added by the CEO: ' || why)
  returning id into v_id;
  if p_clock_out is not null then
    update attendance set clock_out_time = p_clock_out where id = v_id;
  end if;
  update attendance set attendance_status = p_status where id = v_id and attendance_status is distinct from p_status;
  end if;
  select * into r from attendance where id = v_id;
  if coalesce(p_excuse_late, false) and r.late_minutes > 0 then
    update attendance set late_excused = true, late_excused_by = auth.uid(), late_excuse_note = why where id = v_id;
    select * into r from attendance where id = v_id;
  end if;

  v_out_s := coalesce(to_char(p_clock_out at time zone 'Asia/Kolkata', fmt), 'not clocked out yet');
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'attendance_add', 'attendance', r.id,
          emp.full_name || ' · ' || to_char(p_day, 'DD Mon YYYY') || ': attendance added ' ||
          to_char(p_clock_in at time zone 'Asia/Kolkata', fmt) || ' → ' || v_out_s ||
          case when p_status = 'half_day' then ' (half day)' else '' end || '. Reason: ' || why ||
          case when v_cancelled then '. Recorded absence cancelled.' else '' end ||
          case when v_merge is not null then ' (their existing session that day was set to these times)' else '' end);
  insert into notifications (user_id, type, title, message, link)
  values (p_employee, 'attendance', 'Attendance added by the CEO',
          to_char(p_day, 'DD Mon') || ': ' || to_char(p_clock_in at time zone 'Asia/Kolkata', fmt) || ' → ' || v_out_s ||
          case when p_status = 'half_day' then ' (half day)' else '' end || ' · ' || why ||
          case when v_cancelled then ' · the absence for that day was cancelled' else '' end,
          '/staff/attendance');
  return jsonb_build_object('id', r.id, 'late_minutes', r.late_minutes, 'total_hours', r.total_hours, 'absence_cancelled', v_cancelled, 'merged', v_merge is not null);
end $$;

revoke all on function add_attendance(uuid, date, timestamptz, timestamptz, text, uuid, text, text, boolean, boolean, boolean) from public, anon;
grant execute on function add_attendance(uuid, date, timestamptz, timestamptz, text, uuid, text, text, boolean, boolean, boolean) to authenticated;

-- CEO: remove a session clocked by mistake (e.g. an extra clock-in at 5:40 PM after the day was already clocked out).
-- A reason is required; the removed times are kept in the audit log; the other sessions that day are renumbered and
-- the late mark worked out again; the person is told.
create or replace function remove_attendance(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare
  r   attendance%rowtype;
  why text := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');
  who text;
  fmt text := 'HH12:MI AM';
  txt text;
begin
  if auth.uid() is null or not is_admin() then raise exception 'Only the CEO can remove attendance.'; end if;
  if why is null or length(why) < 5 then raise exception 'Say why this session is removed (e.g. "Clocked in again by mistake").'; end if;
  select * into r from attendance where id = p_id for update;
  if not found then raise exception 'Attendance not found.'; end if;
  select full_name into who from profiles where id = r.employee_id;
  txt := to_char(r.date, 'DD Mon') || ': ' || to_char(r.clock_in_time at time zone 'Asia/Kolkata', fmt) || ' → '
      || coalesce(to_char(r.clock_out_time at time zone 'Asia/Kolkata', fmt), 'not clocked out');
  delete from attendance where id = p_id;
  -- renumber the day's other sessions (1, 2, 3 …) and work out the late mark again
  update attendance a set session_no = x.n
    from (select id, row_number() over (order by clock_in_time) as n from attendance
           where employee_id = r.employee_id and date = r.date) x
   where a.id = x.id and a.session_no is distinct from x.n;
  perform attendance_recalc_late(r.employee_id, r.date);
  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
  values (auth.uid(), 'attendance_removed', 'attendance', p_id::text,
          coalesce(who, 'Staff') || ' · session removed ' || txt || '. Reason: ' || why, to_jsonb(r));
  insert into notifications (user_id, type, title, message, link)
  values (r.employee_id, 'attendance', 'Attendance session removed by the CEO', txt || ' · ' || why, '/staff/attendance');
end $$;
revoke all on function remove_attendance(uuid, text) from public, anon;
grant execute on function remove_attendance(uuid, text) to authenticated;

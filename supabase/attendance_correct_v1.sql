-- ═══════════════════════════════════════════════════════════════
-- attendance_correct_v1.sql
-- The CEO corrects a clock-in / clock-out time (4 Dec 2026), also one that was already set by hand
-- ("Set time") or by the phone. Example: Deviga's clock-out was entered wrongly.
--   · correct_attendance(session, clock-in, clock-out, reason): CEO only (role admin).
--   · Changing a time that was already there needs a reason. Filling a missing clock-out does not.
--   · Checks: clock-out after clock-in, not in the future, a session of at most 20 hours, the clock-in
--     stays on the session's day, and no overlap with the person's other sessions that day.
--   · Hours and overtime are recalculated (attendance_guard); the late mark too if the first clock-in moved.
--   · The session keeps who corrected it, when and why (shown as "corrected" on the page),
--     the audit log keeps the old and new times, and the employee gets a notification.
-- Needs leave_short_v1.sql (attendance_recalc_late). Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table attendance add column if not exists corrected_at    timestamptz;
alter table attendance add column if not exists corrected_by    uuid references profiles(id);
alter table attendance add column if not exists correction_note text;

create or replace function correct_attendance(p_id uuid, p_clock_in timestamptz, p_clock_out timestamptz, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r        attendance%rowtype;
  why      text := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');
  who      text := (select full_name from profiles where id = auth.uid());
  new_in   timestamptz;
  in_chg   boolean;
  out_chg  boolean;
  clash    attendance%rowtype;
  fmt      text := 'HH12:MI AM';
  changes  text := '';
  nr       attendance%rowtype;
begin
  if auth.uid() is null or not is_admin() then raise exception 'Only the CEO can correct attendance times.'; end if;
  select * into r from attendance where id = p_id for update;
  if not found then raise exception 'Attendance not found.'; end if;

  new_in  := coalesce(p_clock_in, r.clock_in_time);
  in_chg  := new_in is distinct from r.clock_in_time;
  out_chg := p_clock_out is distinct from r.clock_out_time;
  if not in_chg and not out_chg then raise exception 'Nothing changed.'; end if;

  if p_clock_out is null then raise exception 'Enter the clock-out time.'; end if;
  if (new_in at time zone 'Asia/Kolkata')::date <> r.date then
    raise exception 'The clock-in must stay on % (the day of this session).', to_char(r.date, 'DD Mon');
  end if;
  if p_clock_out <= new_in then
    raise exception 'The clock-out (%) must be after the clock-in (%).',
      to_char(p_clock_out at time zone 'Asia/Kolkata', fmt), to_char(new_in at time zone 'Asia/Kolkata', fmt);
  end if;
  if p_clock_out > now() + interval '1 minute' or new_in > now() then raise exception 'That time has not happened yet.'; end if;
  if p_clock_out - new_in > interval '20 hours' then raise exception 'A session cannot be longer than 20 hours. Check the times.'; end if;
  -- Changing a time that was already recorded needs a reason (filling a forgotten clock-out does not)
  if (in_chg or r.clock_out_time is not null) and (why is null or length(why) < 3) then
    raise exception 'Say why the time is corrected (e.g. "Typed 19:45 by mistake, left at 18:30").';
  end if;

  select * into clash from attendance
   where employee_id = r.employee_id and id <> r.id and clock_in_time is not null
     and tstzrange(clock_in_time, coalesce(clock_out_time, greatest(now(), clock_in_time + interval '1 second')))
         && tstzrange(new_in, p_clock_out)
   order by clock_in_time limit 1;
  if found then
    raise exception 'That overlaps their other session (% → %). Correct that one first.',
      to_char(clash.clock_in_time at time zone 'Asia/Kolkata', fmt),
      coalesce(to_char(clash.clock_out_time at time zone 'Asia/Kolkata', fmt), 'still open');
  end if;

  update attendance set clock_in_time = new_in, clock_out_time = p_clock_out,
         corrected_at = now(), corrected_by = auth.uid(), correction_note = coalesce(why, correction_note)
   where id = r.id
   returning * into nr;

  if in_chg and coalesce(r.session_no, 1) = 1 then
    perform attendance_recalc_late(r.employee_id, r.date);
  end if;

  if in_chg then
    changes := 'Clock-in ' || to_char(r.clock_in_time at time zone 'Asia/Kolkata', fmt) || ' → ' || to_char(new_in at time zone 'Asia/Kolkata', fmt);
  end if;
  if out_chg then
    changes := changes || case when changes <> '' then ' · ' else '' end || 'Clock-out '
      || coalesce(to_char(r.clock_out_time at time zone 'Asia/Kolkata', fmt), 'not recorded') || ' → '
      || to_char(p_clock_out at time zone 'Asia/Kolkata', fmt)
      || case when (p_clock_out at time zone 'Asia/Kolkata')::date > r.date then ' (next day)' else '' end;
  end if;

  insert into notifications (user_id, type, title, message, link)
  values (r.employee_id, 'attendance',
          'Your attendance on ' || to_char(r.date, 'DD Mon') || ' was corrected by the CEO',
          changes || ' · ' || coalesce(nr.total_hours::text, '0') || ' h' || coalesce(' · Reason: ' || why, ''),
          '/staff/attendance');
  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
  values (auth.uid(), 'attendance_corrected', 'attendance', r.id::text,
          coalesce((select full_name from profiles where id = r.employee_id), 'Staff') || ', ' || to_char(r.date, 'DD Mon YYYY')
            || ': ' || changes || ' by ' || coalesce(who, 'CEO') || coalesce('. ' || why, ''),
          jsonb_build_object('employee_id', r.employee_id, 'date', r.date,
                             'old_in', r.clock_in_time, 'old_out', r.clock_out_time,
                             'new_in', new_in, 'new_out', p_clock_out, 'reason', why));

  return jsonb_build_object('total_hours', nr.total_hours, 'late_minutes',
                            (select late_minutes from attendance where id = r.id), 'changes', changes);
end;$$;
revoke all on function correct_attendance(uuid, timestamptz, timestamptz, text) from public, anon;
grant execute on function correct_attendance(uuid, timestamptz, timestamptz, text) to authenticated;

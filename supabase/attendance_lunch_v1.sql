-- ═══════════════════════════════════════════════════════════════
-- attendance_lunch_v1.sql
-- Lunch break for office staff (2 Dec 2026).
--   · Office staff ("Office" attendance type) may clock out for lunch and clock in again, only
--     "At the office" (inside the office radius, the same GPS check as the morning).
--   · Breaks a day: business_settings office_hours.breaks_per_day (default 1, at most 3;
--     0 = once a day as before). Field staff are unchanged (up to 12 sessions a day).
--   · office_hours.lunch_minutes (default 60, counted from the clock-out) is the allowed break: Team attendance shows each
--     break and marks a longer one. Hours worked = the sum of the sessions, so the break is not work time.
--   · Late marks are unchanged: only the first clock-in of the day can be late.
-- Needs attendance_forgot_v1.sql first. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

update business_settings set data = '{"breaks_per_day": 1, "lunch_minutes": 60}'::jsonb || data where key = 'office_hours';

create or replace function attendance_clock_in(
  p_device uuid, p_secret text, p_work_type text, p_project uuid,
  p_lat double precision, p_lng double precision, p_accuracy double precision, p_address text,
  p_ticket uuid default null, p_purpose text default null, p_note text default null, p_quotation uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare dev uuid; new_id uuid; mode text; done int; breaks int; open_rec attendance%rowtype; tk service_tickets%rowtype; who text;
        today date := (now() at time zone 'Asia/Kolkata')::date; proj uuid := p_project;
        wt text := case when p_work_type in ('office', 'outside') and p_ticket is null then p_work_type else 'site' end;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in again.'; end if;
  if is_admin() then raise exception 'The CEO does not clock in or out.'; end if;
  dev := _check_attendance_device(p_device, p_secret);
  perform pg_advisory_xact_lock(hashtext('attendance:' || auth.uid()::text));

  select coalesce(attendance_mode, 'office') into mode from profiles where id = auth.uid();
  select * into open_rec from attendance
    where employee_id = auth.uid() and clock_out_time is null and attendance_session_is_current(date, clock_in_time)
    order by clock_in_time desc limit 1;
  if found then
    raise exception 'You are still clocked in since % (session %). Clock out first.',
      to_char(open_rec.clock_in_time at time zone 'Asia/Kolkata', 'HH12:MI AM'), open_rec.session_no;
  end if;
  -- Forgotten sessions from earlier days: tell the CEO (once per session) and carry on
  select full_name into who from profiles where id = auth.uid();
  for open_rec in select * from attendance
      where employee_id = auth.uid() and clock_out_time is null and not attendance_session_is_current(date, clock_in_time)
        and forgot_reported_at is null loop
    insert into notifications (user_id, type, title, message, link)
      select id, 'attendance', 'Forgot to clock out',
             coalesce(who, 'A staff member') || ' did not clock out on ' || to_char(open_rec.date, 'DD Mon') || ' (in at '
               || to_char(open_rec.clock_in_time at time zone 'Asia/Kolkata', 'HH12:MI AM') || '). Set the clock-out time in Attendance → Team attendance.',
             '/staff/attendance?date=' || open_rec.date::text
        from profiles where role = 'admin' and status = 'active';
    update attendance set forgot_reported_at = now() where id = open_rec.id;
  end loop;
  -- Office staff: clock out for lunch (a break) and clock in again AT THE OFFICE. Breaks a day:
  -- office_hours.breaks_per_day (1 by default, at most 3; 0 = once a day, as before).
  if mode = 'office' then
    done := (select count(*) from attendance where employee_id = auth.uid() and date = today);
    if done > 0 then
      breaks := greatest(0, least(3, coalesce(nullif(setting('office_hours') ->> 'breaks_per_day', '')::int, 1)));
      if done > breaks then
        if breaks = 0 then
          raise exception 'You have already clocked in today. (Office attendance is once a day; ask the CEO to set your attendance type to "Field" if you work in several places a day.)';
        end if;
        raise exception 'You have already clocked in again after your break today (% break% a day). Ask the CEO to correct your attendance if needed.',
          breaks, case when breaks > 1 then 's' else '' end;
      end if;
      if wt <> 'office' then
        raise exception 'Back from your break? Choose "At the office" and clock in there.';
      end if;
    end if;
  end if;
  if (select count(*) from attendance where employee_id = auth.uid() and date = today) >= 12 then
    raise exception 'That is 12 sessions today already. Ask the CEO to correct your attendance.';
  end if;
  if p_ticket is not null then
    select * into tk from service_tickets where id = p_ticket;
    if not found or (tk.assigned_to is distinct from auth.uid() and not is_manager()) then
      raise exception 'That service job is not given to you.';
    end if;
    if tk.status in ('resolved', 'closed', 'cancelled') then raise exception 'That service job is already finished.'; end if;
    proj := coalesce(tk.project_id, p_project);
  elsif wt = 'outside' then
    -- Optional links: only to a lead or project this person can see
    if p_quotation is not null and not can_view_quotation(p_quotation) then
      raise exception 'That lead is not one of yours.';
    end if;
    if p_project is not null and not can_view_project(p_project) then
      raise exception 'That project is not one of yours.';
    end if;
  elsif wt = 'site' and p_project is not null and not is_manager() and not exists (
    select 1 from project_employees where project_id = p_project and employee_id = auth.uid() and released_date is null) then
    raise exception 'You are not assigned to that project.';
  end if;
  insert into attendance (employee_id, work_type, project_id, service_ticket_id, quotation_id, purpose, purpose_note,
                          clock_in_lat, clock_in_lng, clock_in_accuracy_m, clock_in_address, device_id)
    values (auth.uid(), wt, case when wt = 'office' then null else proj end, p_ticket,
            case when wt = 'outside' then p_quotation end, case when wt = 'outside' then p_purpose end,
            case when wt = 'outside' then p_note end,
            p_lat, p_lng, p_accuracy, left(p_address, 500), dev)
    returning id into new_id;
  if p_ticket is not null and tk.status in ('open', 'assigned') then
    update service_tickets set status = 'in_progress' where id = p_ticket;
  end if;
  return new_id;
end;$$;
revoke all on function attendance_clock_in(uuid, text, text, uuid, double precision, double precision, double precision, text, uuid, text, text, uuid) from public, anon;
grant execute on function attendance_clock_in(uuid, text, text, uuid, double precision, double precision, double precision, text, uuid, text, text, uuid) to authenticated;

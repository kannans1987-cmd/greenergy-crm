-- ═══════════════════════════════════════════════════════════════
-- attendance_monitor_v1.sql
-- "Attendance monitor": the CEO ticks it for a person in User Management (profiles.attendance_monitor).
-- That person can then SEE everyone's attendance, read only, exactly like a Sr / Jr Admin Manager does
-- (Team attendance table, who is on leave, late marks, the monthly attendance report), without being
-- given any power to allocate work.
--
-- Nothing here lets them change attendance:
--   · staff have no insert / update / delete policy on attendance; clock-in / out is only for oneself
--   · correcting times, excusing late marks, welfare sanctions and attendance phones stay CEO only
--   · only the CEO can give or take away the tick (guard below)
-- Needs attendance_view_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table profiles add column if not exists attendance_monitor boolean not null default false;

-- Only the CEO can change the tick. A separate trigger so profile_guard() (redefined by several
-- other scripts) is left exactly as it is.
create or replace function profile_attendance_monitor_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if new.attendance_monitor is distinct from old.attendance_monitor then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;
drop trigger if exists trg_profile_attendance_monitor_guard on profiles;
create trigger trg_profile_attendance_monitor_guard before update on profiles
  for each row execute function profile_attendance_monitor_guard();

create or replace function is_attendance_monitor()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status = 'active' and attendance_monitor);
$$;
revoke all on function is_attendance_monitor() from public, anon;
grant execute on function is_attendance_monitor() to authenticated;

-- Used by the monthly report (attendance_days) and who-is-on-leave (team_leave_on)
create or replace function can_view_team_attendance()
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager() or my_allocation_level() is not null or is_attendance_monitor();
$$;
revoke all on function can_view_team_attendance() from public, anon;
grant execute on function can_view_team_attendance() to authenticated;

-- Read only: a SELECT policy next to "View own attendance" and "Allocators view attendance"
drop policy if exists "Attendance monitors view attendance" on attendance;
create policy "Attendance monitors view attendance" on attendance for select using (is_attendance_monitor());

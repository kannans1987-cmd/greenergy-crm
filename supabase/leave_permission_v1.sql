-- Permission for everyone except the CEO and Super Admin (20 Dec 2026)
--   · Every staff member (Sr / Jr Admin Manager, Project Manager, BDM, Office Assistant, interns, field staff)
--     applies for permission hours (and leave) from the Leave page or the dashboard "Permission (hours)" button.
--   · The CEO and the Super Admin decide requests; they do not apply for leave or permission for themselves.
--     They can still record an absence for someone else.
-- Fires before trg_leave_guard (triggers run in name order). Needs leave_cancel_v1.sql. Safe to run more than once.

create or replace function leave_apply_who()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and is_admin() and new.employee_id = auth.uid() and new.type <> 'absence' then
    raise exception 'The CEO and the Super Admin do not apply for leave or permission; they approve them.';
  end if;
  return new;
end;$$;

drop trigger if exists trg_leave_apply_who on leaves;
create trigger trg_leave_apply_who before insert on leaves for each row execute function leave_apply_who();

-- Interns (15 Dec 2026)
-- Staff under 18 are enrolled as interns. An intern is staff (role 'employee') with profiles.intern = true, so
-- every page works for them as for other staff, but an intern:
--   · cannot be a Sr / Jr Admin Manager, Project Manager or BDM (no allocation level: cannot give work),
--   · gets no supplier-price, quotation edit / view-all or invoice access.
-- User Management → Role → "Intern" sets it (CEO only). When a date of birth is saved and the person is under 18,
-- they become an intern automatically (unless they hold a manager role; the CEO sees an "Under 18" warning then).
-- Turning 18 does not end the internship: the CEO changes the role when they are taken on as staff.
-- Needs birthday_v1.sql and pm_team_v1.sql. Safe to run more than once.

alter table profiles add column if not exists intern boolean not null default false;

-- Age in whole years on a day
create or replace function age_on(p_dob date, p_day date)
returns int language sql immutable as $$ select extract(year from age(p_day, p_dob))::int; $$;

-- Only the CEO changes access columns (now also intern). The automatic intern marking below is allowed through.
create or replace function profile_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() or current_setting('gss.intern_auto', true) = '1' then return new; end if;
  if new.role is distinct from old.role or new.status is distinct from old.status
     or new.price_access is distinct from old.price_access or new.email is distinct from old.email
     or new.approved_by is distinct from old.approved_by
     or new.quotation_access is distinct from old.quotation_access
     or new.quotation_view is distinct from old.quotation_view
     or new.allocation_level is distinct from old.allocation_level
     or new.bdm_team is distinct from old.bdm_team
     or new.invoice_access is distinct from old.invoice_access
     or new.pm_team is distinct from old.pm_team
     or new.intern is distinct from old.intern then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;

-- An intern is plain staff with no manager level and no special access
create or replace function intern_rules()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.intern then
    if new.role <> 'employee' then raise exception 'Only staff can be interns (not the CEO or an admin manager).'; end if;
    new.allocation_level := null;
    new.price_access := null;
    new.quotation_access := false;
    new.quotation_view := false;
    new.invoice_access := false;
  end if;
  return new;
end;$$;
drop trigger if exists trg_profile_intern on profiles;
create trigger trg_profile_intern before insert or update on profiles
  for each row execute function intern_rules();

-- Date of birth saved and under 18: enrol as an intern
create or replace function birthday_intern()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if age_on(new.date_of_birth, ist_today()) < 18 then
    perform set_config('gss.intern_auto', '1', true);
    update profiles set intern = true
     where id = new.employee_id and role = 'employee' and allocation_level is null and not intern;
    perform set_config('gss.intern_auto', '', true);
  end if;
  return new;
end;$$;
drop trigger if exists trg_birthday_intern on staff_birthdays;
create trigger trg_birthday_intern after insert or update of date_of_birth on staff_birthdays
  for each row execute function birthday_intern();

-- Everyone already under 18
update profiles p set intern = true
  from staff_birthdays b
 where b.employee_id = p.id and age_on(b.date_of_birth, ist_today()) < 18
   and p.role = 'employee' and p.allocation_level is null and not p.intern;

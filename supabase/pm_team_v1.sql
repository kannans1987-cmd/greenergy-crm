-- Project Manager's team (12 Dec 2026)
-- The Project Manager gives work (tasks, site visits, service jobs) to technicians, helpers and Jr Admin Managers.
-- Until now a technician was recognised only if the designation said "technician" or "helper", so site staff
-- written as "Electrician", "Wireman", "Installer" … (or with no designation) did not appear in the PM's list.
--   · Site crew by designation now also covers: electrician, wireman, installer, fitter, welder, plumber,
--     site engineer, site supervisor.
--   · The CEO can tick "PM's team" for anyone in User Management (profiles.pm_team); the Project Manager can
--     then give that person work whatever their designation. A Sr Admin Manager is never in the PM's team.
--   · Only the CEO can change the tick.
-- Needs bdm_team_v1.sql and invoice_access_v1.sql. Safe to run more than once.

alter table profiles add column if not exists pm_team boolean not null default false;

create or replace function profile_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if new.role is distinct from old.role or new.status is distinct from old.status
     or new.price_access is distinct from old.price_access or new.email is distinct from old.email
     or new.approved_by is distinct from old.approved_by
     or new.quotation_access is distinct from old.quotation_access
     or new.quotation_view is distinct from old.quotation_view
     or new.allocation_level is distinct from old.allocation_level
     or new.bdm_team is distinct from old.bdm_team
     or new.invoice_access is distinct from old.invoice_access
     or new.pm_team is distinct from old.pm_team then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;

-- Site crew, by designation (same rule as isFieldCrew in lib/allocation.ts)
create or replace function is_field_crew(p_designation text)
returns boolean language sql immutable as $$
  select coalesce(p_designation, '') ~* '(technician|helper|electrician|wire ?man|installer|fitter|welder|plumber|site ?(engineer|supervisor))';
$$;

-- May this person give work to p_target?
--   CEO / admin manager / Sr: anyone active · Jr: anyone active except a Sr
--   Project Manager: themselves, Jr Admin Managers, site crew by designation, and staff ticked "PM's team" (never a Sr)
--   BDM: themselves, staff ticked "BDM's team" (never a Sr), and plain staff with a sales designation
-- Empty = taking the work away, always allowed to allocators.
create or replace function can_allocate_to(p_target uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select case
    when not can_allocate() then false
    when p_target is null then true
    when not exists (select 1 from profiles where id = p_target and status = 'active') then false
    when is_manager() then true
    when my_allocation_level() = 'senior' then true
    when my_allocation_level() = 'project' then
      p_target = auth.uid()
      or exists (select 1 from profiles where id = p_target and role = 'employee'
                   and coalesce(allocation_level, '') <> 'senior'
                   and (allocation_level = 'junior' or pm_team or is_field_crew(designation)))
    when my_allocation_level() = 'bdm' then
      p_target = auth.uid()
      or exists (select 1 from profiles where id = p_target and role = 'employee'
                   and ((bdm_team and coalesce(allocation_level, '') <> 'senior')
                        or (allocation_level is null and is_sales_staff(designation))))
    else not exists (select 1 from profiles where id = p_target and allocation_level = 'senior' and role = 'employee')
  end;
$$;

create or replace function allocation_refusal()
returns text language sql stable security definer set search_path = public as $$
  select case my_allocation_level()
    when 'junior' then 'A Jr Admin Manager can allocate work to anyone except a Sr Admin Manager. Ask the Sr Admin Manager or the CEO.'
    when 'project' then 'A Project Manager can allocate work to Solar Technicians, Helpers, Jr Admin Managers and people the CEO ticked "PM''s team". Ask the CEO to add the person to the PM''s team.'
    when 'bdm' then 'A Business Development Manager can allocate work only to their team (ticked "BDM''s team" in User Management, or a sales designation) and to themselves. Ask the CEO to add the person to the BDM''s team.'
    else 'You can only allocate work to active staff.' end;
$$;

-- ═══════════════════════════════════════════════════════════════
-- bdm_team_v1.sql
-- BDM's team by name, 9 Dec 2026: the CEO ticks "BDM's team" for a person in User Management
-- (profiles.bdm_team). The BDM can then give work to that person, whatever their designation
-- (e.g. Deviga, Selvam, Mohana). Staff with a sales designation stay in the team as before.
-- A Sr Admin Manager is never in the BDM's team. Only the CEO can change the tick.
-- Needs bdm_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table profiles add column if not exists bdm_team boolean not null default false;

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
     or new.bdm_team is distinct from old.bdm_team then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;

-- May this person give work to p_target?
--   CEO / admin manager / Sr: anyone active · Jr: anyone active except a Sr
--   Project Manager: technicians, helpers, Jr Admin Managers and themselves (never a Sr)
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
                   and (allocation_level = 'junior' or is_field_crew(designation)))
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
    when 'project' then 'A Project Manager can allocate work only to Solar Technicians, Helpers and Jr Admin Managers. Ask the Sr Admin Manager or the CEO.'
    when 'bdm' then 'A Business Development Manager can allocate work only to their team (ticked "BDM''s team" in User Management, or a sales designation) and to themselves. Ask the CEO to add the person to the BDM''s team.'
    else 'You can only allocate work to active staff.' end;
$$;

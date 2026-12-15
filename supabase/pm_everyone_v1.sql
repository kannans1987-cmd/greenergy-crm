-- Project Manager gives work to everyone (15 Dec 2026)
-- Until now the Project Manager could give work (tasks, site visits, quotation work, service jobs) only to
-- site crew, Jr Admin Managers and people ticked "PM's team". Now the rule is the same as a Jr Admin Manager's:
-- anyone active (office staff, Jr Admin Managers, BDM, admin managers …) except a Sr Admin Manager.
-- The "PM's team" tick (pm_team_v1.sql) stays in the database but no longer limits anything.
-- Needs pm_team_v1.sql. Safe to run more than once.

-- May this person give work to p_target?
--   CEO / admin manager / Sr: anyone active · Jr and Project Manager: anyone active except a Sr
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
    when 'project' then 'A Project Manager can allocate work to anyone except a Sr Admin Manager. Ask the Sr Admin Manager or the CEO.'
    when 'bdm' then 'A Business Development Manager can allocate work only to their team (ticked "BDM''s team" in User Management, or a sales designation) and to themselves. Ask the CEO to add the person to the BDM''s team.'
    else 'You can only allocate work to active staff.' end;
$$;

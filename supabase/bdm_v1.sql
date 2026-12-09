-- ═══════════════════════════════════════════════════════════════
-- bdm_v1.sql
-- Business Development Manager (BDM), 9 Dec 2026: a fourth work-allocation level
-- (profiles.allocation_level = 'bdm'), set by the CEO in User Management → Role → Business Development Manager.
--   · Gives work (tasks, quotation people / site visit / follow-up, service jobs) to:
--       - sales staff (designation contains sales, business development, BDE, marketing, telecaller,
--         tele-caller or customer relation), who are plain staff (not a Sr / Jr Admin Manager, Project Manager or BDM),
--       - themselves.
--     Never to technicians, helpers, Sr / Jr Admin Managers, Project Managers, the admin manager or the CEO.
--   · Like the other levels: sees every quotation and lead (no supplier cost / margin), logs enquiries,
--     marks leads hot / cold, sees team attendance (view only). Changes to a quotation they are not
--     working on go to the CEO as a change request. Does not approve leave.
--   · Sales insights (the sales dashboard) is opened to the BDM on the website.
-- Needs allocation_levels_v1.sql and project_manager_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table profiles drop constraint if exists profiles_allocation_level_check;
alter table profiles add constraint profiles_allocation_level_check
  check (allocation_level is null or allocation_level in ('senior', 'junior', 'project', 'bdm'));

-- Sales team, by designation: "Sales Executive", "BDE", "Business Development Executive", "Telecaller" …
create or replace function is_sales_staff(p_designation text)
returns boolean language sql immutable as $$
  select coalesce(p_designation, '') ~* '(sales|business\s*dev|\mbde\M|marketing|tele\s*-?\s*call|customer\s*relation)';
$$;

-- May this person give work to p_target?
--   CEO / admin manager / Sr: anyone active · Jr: anyone active except a Sr
--   Project Manager: technicians, helpers, Jr Admin Managers and themselves (never a Sr)
--   BDM: sales staff (plain staff) and themselves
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
                   and allocation_level is null and is_sales_staff(designation))
    else not exists (select 1 from profiles where id = p_target and allocation_level = 'senior' and role = 'employee')
  end;
$$;

create or replace function allocation_refusal()
returns text language sql stable security definer set search_path = public as $$
  select case my_allocation_level()
    when 'junior' then 'A Jr Admin Manager can allocate work to anyone except a Sr Admin Manager. Ask the Sr Admin Manager or the CEO.'
    when 'project' then 'A Project Manager can allocate work only to Solar Technicians, Helpers and Jr Admin Managers. Ask the Sr Admin Manager or the CEO.'
    when 'bdm' then 'A Business Development Manager can allocate work only to the sales team (designation such as Sales Executive, BDE or Telecaller) and to themselves. Ask the Sr Admin Manager or the CEO.'
    else 'You can only allocate work to active staff.' end;
$$;

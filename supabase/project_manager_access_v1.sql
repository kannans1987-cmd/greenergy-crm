-- Project Manager sees and works on every project (12 Dec 2026)
-- The Project Manager (User Management → Role → Project Manager, allocation_level = 'project') should know
-- every project registered with us, from the job card ("login") to closing:
--   · Sees every project: details, stages, team, documents, payments and receipts, commissioning report.
--   · Sees every job card with its daily logs, materials, manpower, tests and expenses.
--   · Works on every project like its administrative officer: tracks the stages, releases people (adds only
--     technicians, helpers and Jr Admin Managers, as before), fills the commissioning report, updates and closes it.
--   · Moves job-card stages and signs job cards off.
--   · Can clock in at any project site.
-- Stays with the CEO / admin manager: creating job cards, appointing the officer, recording payments,
-- approving expenses, deleting projects or documents. Invoices need the separate "Invoices" tick.
-- Needs project_manager_v1.sql, project_team_v1.sql and invoice_access_v1.sql. Safe to run more than once.

create or replace function is_project_manager()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status = 'active'
                   and role = 'employee' and allocation_level = 'project');
$$;

-- Officer-like rights on every project. Adding people keeps the Project Manager rule
-- (technicians, helpers, Jr Admin Managers, themselves), so is_project_officer() is not widened.
create or replace function can_work_on_project(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager() or is_project_officer(p_project) or is_project_manager()
      or exists (select 1 from project_employees where project_id = p_project and employee_id = auth.uid() and released_date is null and is_staff());
$$;

drop policy if exists "Project manager tracks milestones" on project_stage_history;
create policy "Project manager tracks milestones" on project_stage_history for update
  using (is_project_manager()) with check (is_project_manager());
drop policy if exists "Project manager manages team" on project_employees;
create policy "Project manager manages team" on project_employees for update
  using (is_project_manager()) with check (is_project_manager());

-- invoice_access_v1 version + the Project Manager
create or replace function can_view_project(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager()
      or is_project_manager()
      or exists (select 1 from projects p where p.id = p_project and p.admin_officer_id = auth.uid())
      or exists (select 1 from project_employees pe where pe.project_id = p_project and pe.employee_id = auth.uid())
      or exists (select 1 from projects p join quotation_requests q on q.id = p.quotation_id
                  where p.id = p_project and q.assigned_sales_id = auth.uid())
      or exists (select 1 from profiles where id = auth.uid() and status = 'active' and invoice_access);
$$;

-- Update any project (project_guard still keeps the job number, quotation link and officer with the CEO)
drop policy if exists "Project manager updates projects" on projects;
create policy "Project manager updates projects" on projects for update
  using (is_project_manager()) with check (is_project_manager());

-- Job cards and everything recorded on them
drop policy if exists "Project manager views job cards" on job_cards;
create policy "Project manager views job cards" on job_cards for select using (is_project_manager());
drop policy if exists "Project manager updates job cards" on job_cards;
create policy "Project manager updates job cards" on job_cards for update using (is_project_manager()) with check (is_project_manager());
drop policy if exists "Project manager views logs" on job_card_logs;
create policy "Project manager views logs" on job_card_logs for select using (is_project_manager());
drop policy if exists "Project manager views materials" on job_card_materials;
create policy "Project manager views materials" on job_card_materials for select using (is_project_manager());
drop policy if exists "Project manager views manpower" on job_card_manpower;
create policy "Project manager views manpower" on job_card_manpower for select using (is_project_manager());
drop policy if exists "Project manager views tests" on job_card_tests;
create policy "Project manager views tests" on job_card_tests for select using (is_project_manager());
drop policy if exists "Project manager views expenses" on job_card_expenses;
create policy "Project manager views expenses" on job_card_expenses for select using (is_project_manager());

-- Site clock-in at any project (the function body is otherwise unchanged)
do $$
declare src text;
begin
  select pg_get_functiondef(oid) into src from pg_proc
   where proname = 'attendance_clock_in' and pronamespace = 'public'::regnamespace
   order by pronargs desc limit 1;
  if src is null then return; end if;
  if position('is_project_manager()' in src) > 0 then return; end if;   -- already changed
  if position('and not is_manager() and not exists (' in src) = 0 then
    raise notice 'attendance_clock_in: site check not found, left as it was'; return;
  end if;
  execute replace(src, 'and not is_manager() and not exists (', 'and not is_manager() and not is_project_manager() and not exists (');
end $$;

-- ═══════════════════════════════════════════════════════════════
-- project_team_v1.sql
-- Assigning people to a project and creating their job cards.
-- Fixes: project_employees had row security switched on but no rules, so nobody could read or add
-- assignments from the CRM (the "Create Job Card" list was always empty and "Assign Employees" in the
-- New Project form did nothing), and job_cards could not be created from the CRM at all.
--   · Anyone who can see a project sees its team.
--   · assign_to_project(): adds the person to the project and creates their job card in one step.
--     Allowed for the CEO / Super Admin / admin manager (anyone), the project's administrative officer
--     (anyone on staff), and Sr / Jr Admin Manager and Project Manager within their allocation rules.
--     If the person is already on the project, a new job card is created only when they have no open one.
--   · One open assignment per person per project.
-- Needs workflow_v2.sql, allocation_levels_v1.sql, project_manager_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

-- Read: whoever can see the project sees its team
drop policy if exists "View project team" on project_employees;
create policy "View project team" on project_employees for select using (can_view_project(project_id));
-- Change: managers and the project's officer (e.g. release someone); new assignments go through assign_to_project()
drop policy if exists "Manage project team" on project_employees;
create policy "Manage project team" on project_employees for update
  using (is_manager() or is_project_officer(project_id)) with check (is_manager() or is_project_officer(project_id));
drop policy if exists "Remove from project team" on project_employees;
create policy "Remove from project team" on project_employees for delete using (is_manager());

-- One open assignment per person per project (skipped, with a notice, if old duplicates exist)
do $$ begin
  create unique index if not exists project_employees_one_open on project_employees (project_id, employee_id) where released_date is null;
exception when others then
  raise notice 'Duplicate open assignments exist; the one-per-person rule was not added: %', sqlerrm;
end $$;

-- The automatic job card on assignment runs with the database's rights (job_cards has no insert rule
-- for staff), and never makes a second open card for the same person on the same project
create or replace function create_job_card_for_assignment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from job_cards where project_id = new.project_id and employee_id = new.employee_id and status <> 'completed') then
    return new;
  end if;
  insert into job_cards (job_card_number, employee_id, project_id, role_in_project, start_date)
  values ('GSS-JC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('job_card_number_seq')::text, 3, '0'),
          new.employee_id, new.project_id, new.role_in_project, new.assigned_date)
  on conflict do nothing;
  return new;
end;$$;

-- Assign a person to a project and give them a job card. Returns the job card number.
create or replace function assign_to_project(p_project uuid, p_employee uuid, p_role text default null, p_start date default null)
returns text language plpgsql security definer set search_path = public as $$
declare
  officer boolean := is_project_officer(p_project);
  jc text;
  start_on date := coalesce(p_start, (now() at time zone 'Asia/Kolkata')::date);
  role_txt text := nullif(left(btrim(coalesce(p_role, '')), 80), '');
begin
  if not exists (select 1 from projects where id = p_project) then raise exception 'Project not found.'; end if;
  if not exists (select 1 from profiles where id = p_employee and status = 'active') then raise exception 'Choose an active staff member.'; end if;
  if not (is_manager() or officer or (can_allocate() and can_allocate_to(p_employee))) then
    raise exception '%', case when can_allocate() then allocation_refusal() else 'Only the CEO, the admin manager or the project''s officer can assign people to this project.' end;
  end if;
  if exists (select 1 from projects where id = p_project and status in ('completed', 'cancelled')) then
    raise exception 'This project is closed. Reopen it (In progress) to add people.';
  end if;

  select job_card_number into jc from job_cards
   where project_id = p_project and employee_id = p_employee and status <> 'completed' limit 1;
  if jc is not null then
    raise exception '% already has an open job card (%) on this project.', (select full_name from profiles where id = p_employee), jc;
  end if;

  if exists (select 1 from project_employees where project_id = p_project and employee_id = p_employee and released_date is null) then
    -- already on the project (their earlier card was closed): a new job card
    insert into job_cards (job_card_number, employee_id, project_id, role_in_project, start_date)
    values ('GSS-JC-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('job_card_number_seq')::text, 3, '0'),
            p_employee, p_project, role_txt, start_on);
    if role_txt is not null then
      update project_employees set role_in_project = role_txt where project_id = p_project and employee_id = p_employee and released_date is null;
    end if;
  else
    insert into project_employees (project_id, employee_id, role_in_project, assigned_date)
    values (p_project, p_employee, role_txt, start_on);   -- the trigger creates the job card
  end if;

  select job_card_number into jc from job_cards
   where project_id = p_project and employee_id = p_employee and status <> 'completed' order by created_at desc limit 1;
  insert into notifications (user_id, type, title, message, link)
  select p_employee, 'project', 'New job card for you',
         coalesce(pr.job_number, pr.project_number, pr.name) || ' · ' || coalesce(pr.customer_name, pr.name) || coalesce(' · ' || role_txt, ''),
         '/staff/job-cards'
    from projects pr where pr.id = p_project and p_employee <> auth.uid();
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'project_assigned', 'projects', p_project::text,
          (select full_name from profiles where id = p_employee) || ' assigned' || coalesce(' as ' || role_txt, '') || '; job card ' || coalesce(jc, '—'));
  return jc;
end;$$;
revoke all on function assign_to_project(uuid, uuid, text, date) from public, anon;
grant execute on function assign_to_project(uuid, uuid, text, date) to authenticated;

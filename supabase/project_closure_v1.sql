-- ═══════════════════════════════════════════════════════════════
-- project_closure_v1.sql
-- Job card (project) closure: milestones, dates and notes can be updated at any time, but the project
-- can only be marked "Completed" when everything needed to close it is recorded:
--   · customer name, mobile number, site address, capacity (kWp) and start date
--   · every milestone up to handover is Done, or Not applicable with a reason in its notes
--     (subsidy steps on a project without subsidy need no reason). First service, the maintenance
--     contract and decommissioning come after handover and do not hold up closure.
--   · the commissioning checklist is complete (projects taken over as "ongoing" are exempt, as for the
--     commissioning certificate)
--   · no payment is still due (paid or waived)
-- Closing also records the completion date and closes the team's job cards. A completed project can be
-- reopened (In progress) to correct something. The same rule applies to everyone, the CEO included.
-- Needs workflow_v2.sql, growth_v1.sql and job_card_ongoing_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

-- What is still needed before this project can be closed (empty = ready)
create or replace function project_closure_missing(p_project uuid)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare
  p projects%rowtype;
  miss text[] := '{}';
  s record;
  due numeric;
begin
  if auth.uid() is not null and not can_view_project(p_project) then raise exception 'You do not have access to this project.'; end if;
  select * into p from projects where id = p_project;
  if not found then return array['Project not found']; end if;

  if coalesce(trim(p.customer_name), '') = '' then miss := miss || 'Customer name'::text; end if;
  if coalesce(trim(p.customer_mobile), '') = '' then miss := miss || 'Customer mobile number'::text; end if;
  if coalesce(trim(p.site_address), '') = '' then miss := miss || 'Site address'::text; end if;
  if coalesce(p.capacity_kwp, 0) <= 0 then miss := miss || 'System capacity (kWp)'::text; end if;
  if p.start_date is null then miss := miss || 'Start date'::text; end if;

  for s in select stage_code, stage_name, status, notes, is_subsidy from project_stage_history
            where project_id = p_project and stage_code not in ('first_service', 'maintenance_contract', 'end_of_life')
            order by sort_order loop
    if s.status = 'skipped' then
      if coalesce(trim(s.notes), '') = '' and not (s.is_subsidy and not p.subsidy_job) then
        miss := miss || ('Reason in the notes for "Not applicable": ' || s.stage_name);
      end if;
    elsif s.status <> 'completed' then
      miss := miss || ('Milestone not done: ' || s.stage_name);
    end if;
  end loop;

  if p.onboarded_at is null
     and not exists (select 1 from commissioning_reports where project_id = p_project and completed_at is not null) then
    miss := miss || 'Commissioning checklist completed'::text;
  end if;

  select coalesce(sum(amount - coalesce(amount_received, 0)), 0) into due
    from project_payments where project_id = p_project and status not in ('paid', 'waived');
  if due > 0.5 then
    miss := miss || ('Payment still due: ₹' || to_char(round(due), 'FM99G99G99G990'));
  end if;
  return miss;
end;$$;
revoke all on function project_closure_missing(uuid) from public, anon;
grant execute on function project_closure_missing(uuid) to authenticated;

-- Poka-yoke: "Completed" only when nothing is missing; closing records the date
create or replace function project_closure_gate()
returns trigger language plpgsql security definer set search_path = public as $$
declare miss text[];
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    miss := project_closure_missing(new.id);
    if cardinality(miss) > 0 then
      raise exception 'The job card cannot be closed yet. Still needed: %', array_to_string(miss[1:6], '; ')
        || case when cardinality(miss) > 6 then ' … and ' || (cardinality(miss) - 6) || ' more' else '' end;
    end if;
    new.actual_completion := coalesce(new.actual_completion, (now() at time zone 'Asia/Kolkata')::date);
  end if;
  return new;
end;$$;
drop trigger if exists trg_project_closure_gate on projects;
create trigger trg_project_closure_gate before update of status on projects
  for each row execute function project_closure_gate();

-- After closing: the team's job cards are closed too, and it is recorded
create or replace function project_closed_after()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'completed' and old.status is distinct from 'completed' then
    update job_cards set status = 'completed' where project_id = new.id and status <> 'completed';
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
      values (auth.uid(), 'project_closed', 'projects', new.id::text,
              'Job card ' || coalesce(new.job_number, new.project_number, '') || ' closed: all closure details recorded.');
  end if;
  return null;
end;$$;
drop trigger if exists trg_project_closed_after on projects;
create trigger trg_project_closed_after after update of status on projects
  for each row execute function project_closed_after();

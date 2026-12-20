-- Last Planner System + Critical Path Method (GIOMS · Project execution & manpower) (20 Dec 2026)
--
-- CPM on every job card
--   · Each milestone has a duration (calendar days) and the milestones it waits for. Defaults come from
--     business_settings 'planning'.cpm (CEO-editable); the planner can change them per job card.
--   · Forward pass from the job's start: done milestones keep their real dates, running ones finish today at the
--     earliest, waiting ones start today at the earliest. Backward pass from the job's finish (the latest
--     non-subsidy milestone; government subsidy credits are tracked but never drive the critical path).
--   · Float = latest start − earliest start. Float 0 = critical: any day lost there delays the job.
--   · Forecast commissioning vs the target date; "use as plan" copies the forecast finish dates into planned dates.
--
-- Last Planner System (weekly, across all jobs)
--   · Look-ahead: milestones starting in the next N weeks (6 by default), with their open constraints.
--   · Constraints log: what must be in place before work can start (material, approval, payment, customer, …),
--     with an owner and a need-by date. Anyone who can see the job raises one; the owner, raiser or a planner clears it.
--   · Weekly work plan: promises (commitments) by day, person and job. A promise on a milestone that still has an
--     open constraint is refused ("make ready first"). One person: at most N promises a day (3 by default; levels
--     the load, Lean). Planners: CEO, admin managers, Sr / Jr Admin Managers and Project Managers.
--   · Each promise is closed Done or Not done; Not done needs a reason. PPC = done ÷ closed, by week, person and job,
--     with a Pareto of the reasons.
-- Needs workflow_v2.sql, allocation_levels_v1.sql, project_manager_v1.sql and task_schedule_v1.sql. Safe to run more than once.

insert into business_settings (key, data) values ('planning', jsonb_build_object(
  'lookahead_weeks', 6, 'ppc_target', 80, 'max_per_person_day', 3,
  'cpm', jsonb_build_object(
    'order_confirmed',       jsonb_build_object('dur', 1,  'deps', jsonb_build_array()),
    'site_survey',           jsonb_build_object('dur', 3,  'deps', jsonb_build_array('order_confirmed')),
    'design',                jsonb_build_object('dur', 3,  'deps', jsonb_build_array('site_survey')),
    'pmsg_application',      jsonb_build_object('dur', 2,  'deps', jsonb_build_array('order_confirmed')),
    'discom_application',    jsonb_build_object('dur', 4,  'deps', jsonb_build_array('design')),
    'material_procurement',  jsonb_build_object('dur', 4,  'deps', jsonb_build_array('design')),
    'material_delivery',     jsonb_build_object('dur', 10, 'deps', jsonb_build_array('material_procurement')),
    'structure_work',        jsonb_build_object('dur', 3,  'deps', jsonb_build_array('material_delivery')),
    'panel_installation',    jsonb_build_object('dur', 2,  'deps', jsonb_build_array('structure_work')),
    'inverter_electrical',   jsonb_build_object('dur', 1,  'deps', jsonb_build_array('panel_installation')),
    'testing',               jsonb_build_object('dur', 2,  'deps', jsonb_build_array('inverter_electrical')),
    'discom_inspection',     jsonb_build_object('dur', 4,  'deps', jsonb_build_array('testing', 'discom_application')),
    'net_meter_sync',        jsonb_build_object('dur', 9,  'deps', jsonb_build_array('discom_inspection')),
    'commissioning',         jsonb_build_object('dur', 3,  'deps', jsonb_build_array('net_meter_sync')),
    'subsidy_claim',         jsonb_build_object('dur', 2,  'deps', jsonb_build_array('commissioning', 'pmsg_application')),
    'central_subsidy',       jsonb_build_object('dur', 30, 'deps', jsonb_build_array('subsidy_claim')),
    'state_subsidy',         jsonb_build_object('dur', 45, 'deps', jsonb_build_array('subsidy_claim')),
    'final_payment',         jsonb_build_object('dur', 2,  'deps', jsonb_build_array('commissioning')),
    'handover',              jsonb_build_object('dur', 2,  'deps', jsonb_build_array('commissioning')),
    'warranty_registration', jsonb_build_object('dur', 5,  'deps', jsonb_build_array('handover')))))
on conflict (key) do nothing;

alter table project_stage_history add column if not exists duration_days int check (duration_days is null or duration_days between 0 and 365);
alter table project_stage_history add column if not exists depends_on    text[];

-- ═══ Who plans ═══
create or replace function planning_cfg()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select data from business_settings where key = 'planning'), '{}'::jsonb);
$$;
create or replace function can_plan()
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager() or coalesce(my_allocation_level() in ('senior', 'junior', 'project'), false);
$$;
create or replace function can_plan_project(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select can_plan() or exists (select 1 from projects p where p.id = p_project and p.admin_officer_id = auth.uid());
$$;
create or replace function week_monday(d date)
returns date language sql immutable as $$ select d - (extract(isodow from d)::int - 1); $$;

-- ═══ CPM ═══
create or replace function cpm_calc(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cfg jsonb := planning_cfg() -> 'cpm';
        p projects;
        today date := (now() at time zone 'Asia/Kolkata')::date;
        s0 date; r record; es date; ef date; d int; dep text;
        m jsonb := '{}'::jsonb; codes text[] := '{}'; c text; c2 text;
        endd date; lf date; ls date; lsm jsonb := '{}'::jsonb; out jsonb := '[]'::jsonb; n jsonb; fl int; crit text[] := '{}';
begin
  select * into p from projects where id = p_project;
  if not found then return null; end if;
  s0 := coalesce(p.start_date, (p.created_at at time zone 'Asia/Kolkata')::date, today);

  -- forward pass (milestones in their order; a milestone only waits for earlier ones)
  for r in
    select s.*, coalesce(s.duration_days, (cfg -> s.stage_code ->> 'dur')::int) dur,
           coalesce(s.depends_on, array(select jsonb_array_elements_text(coalesce(cfg -> s.stage_code -> 'deps', '[]'::jsonb)))) deps
      from project_stage_history s where s.project_id = p_project order by s.sort_order, s.created_at
  loop
    continue when r.dur is null;             -- not part of the network (service life, end of life)
    es := s0;
    foreach dep in array coalesce(r.deps, '{}'::text[]) loop
      if m ? dep then es := greatest(es, (m -> dep ->> 'ef')::date); end if;
    end loop;
    d := case when r.status = 'skipped' then 0 else r.dur end;
    if r.status = 'completed' then
      ef := coalesce(r.actual_date, (r.completed_at at time zone 'Asia/Kolkata')::date, es + d);
      es := least(coalesce((r.started_at at time zone 'Asia/Kolkata')::date, ef - d), ef);
    elsif r.status = 'skipped' then
      ef := es;
    elsif r.status = 'in_progress' then
      es := coalesce((r.started_at at time zone 'Asia/Kolkata')::date, least(es, today));
      ef := greatest(es + d, today);
    else
      es := greatest(es, today); ef := es + d;
    end if;
    m := m || jsonb_build_object(r.stage_code, jsonb_build_object(
      'code', r.stage_code, 'name', r.stage_name, 'phase', r.phase, 'status', r.status, 'subsidy', r.is_subsidy,
      'dur', d, 'base_dur', r.dur, 'custom', r.duration_days is not null or r.depends_on is not null,
      'deps', to_jsonb(coalesce(r.deps, '{}'::text[])), 'es', es, 'ef', ef,
      'planned', r.planned_date, 'actual', r.actual_date));
    codes := codes || r.stage_code;
  end loop;
  if array_length(codes, 1) is null then
    return jsonb_build_object('stages', '[]'::jsonb, 'critical', '[]'::jsonb);
  end if;

  select max((v ->> 'ef')::date) into endd from jsonb_each(m) e(k, v) where not (v ->> 'subsidy')::boolean;
  endd := coalesce(endd, today);

  -- backward pass
  for i in reverse array_length(codes, 1) .. 1 loop
    c := codes[i]; n := m -> c; lf := null;
    foreach c2 in array codes loop
      if (m -> c2 -> 'deps') ? c and lsm ? c2 then lf := least(coalesce(lf, (lsm ->> c2)::date), (lsm ->> c2)::date); end if;
    end loop;
    if lf is null then lf := case when (n ->> 'subsidy')::boolean then greatest(endd, (n ->> 'ef')::date) else endd end; end if;
    ls := lf - (n ->> 'dur')::int;
    lsm := lsm || jsonb_build_object(c, ls);
    fl := case when n ->> 'status' in ('completed', 'skipped') then null else ls - (n ->> 'es')::date end;
    m := jsonb_set(m, array[c], n || jsonb_build_object('ls', ls, 'lf', lf, 'float', fl,
           'critical', fl is not null and fl <= 0,
           'slip', case when n ->> 'planned' is not null and n ->> 'status' not in ('completed', 'skipped')
                        then (n ->> 'ef')::date - (n ->> 'planned')::date end));
  end loop;

  foreach c in array codes loop
    out := out || jsonb_build_array(m -> c);
    if (m -> c ->> 'critical')::boolean then crit := crit || c; end if;
  end loop;

  return jsonb_build_object(
    'project_id', p.id, 'start', s0, 'finish', endd, 'target', p.target_commissioning,
    'forecast_commissioning', m -> 'commissioning' ->> 'ef',
    'days_late', case when p.target_commissioning is not null and m ? 'commissioning'
                      then (m -> 'commissioning' ->> 'ef')::date - p.target_commissioning end,
    'stages', out, 'critical', to_jsonb(crit));
end;$$;
revoke all on function cpm_calc(uuid) from public, anon, authenticated;

create or replace function project_cpm(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not can_view_project(p_project) then raise exception 'You cannot see this job card.'; end if;
  return cpm_calc(p_project) || jsonb_build_object('can_plan', can_plan_project(p_project),
    'constraints', coalesce((select jsonb_agg(to_jsonb(k) || jsonb_build_object('owner_name', pr.full_name) order by k.status, k.need_by nulls last)
                              from lps_constraints k left join profiles pr on pr.id = k.owner_id where k.project_id = p_project), '[]'::jsonb));
end;$$;

-- Change one milestone's duration / what it waits for on this job (null = back to the default)
create or replace function set_stage_plan(p_project uuid, p_code text, p_dur int, p_deps text[])
returns void language plpgsql security definer set search_path = public as $$
declare s project_stage_history; bad text;
begin
  if not can_plan_project(p_project) then raise exception 'Only the planners (CEO, admin managers, Sr / Jr Admin, Project Manager) change the job plan.'; end if;
  select * into s from project_stage_history where project_id = p_project and stage_code = p_code;
  if not found then raise exception 'Milestone not found on this job card.'; end if;
  if p_dur is not null and (p_dur < 0 or p_dur > 365) then raise exception 'Duration: 0–365 days.'; end if;
  if p_deps is not null then
    select x into bad from unnest(p_deps) x
     where not exists (select 1 from project_stage_history o where o.project_id = p_project and o.stage_code = x and o.sort_order < s.sort_order)
     limit 1;
    if bad is not null then raise exception 'A milestone can only wait for milestones that come before it (not %).', bad; end if;
  end if;
  update project_stage_history set duration_days = p_dur, depends_on = p_deps where id = s.id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'stage_plan_set', 'projects', p_project::text,
            s.stage_name || ': ' || coalesce(p_dur::text || ' days', 'default duration') || coalesce(', after ' || array_to_string(p_deps, ', '), ''));
end;$$;

-- Copy the forecast finish dates into the planned dates (open milestones only)
create or replace function apply_cpm_dates(p_project uuid)
returns int language plpgsql security definer set search_path = public as $$
declare c jsonb := cpm_calc(p_project); n int;
begin
  if not can_plan_project(p_project) then raise exception 'Only the planners change planned dates.'; end if;
  update project_stage_history s set planned_date = (x ->> 'ef')::date
    from jsonb_array_elements(c -> 'stages') x
   where s.project_id = p_project and s.stage_code = x ->> 'code'
     and s.status not in ('completed', 'skipped') and s.planned_date is distinct from (x ->> 'ef')::date;
  get diagnostics n = row_count;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'cpm_dates_applied', 'projects', p_project::text, n || ' planned dates set from the critical-path forecast');
  return n;
end;$$;

-- ═══ Last Planner: constraints ═══
create table if not exists lps_constraints (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects(id) on delete cascade,
  stage_code      text,
  kind            text not null check (kind in ('material', 'design', 'approval', 'payment', 'customer', 'manpower', 'equipment', 'site', 'information', 'other')),
  description     text not null,
  owner_id        uuid references profiles(id) on delete set null,
  need_by         date,
  status          text not null default 'open' check (status in ('open', 'cleared')),
  created_by      uuid references profiles(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default now(),
  cleared_at      timestamptz,
  cleared_by_name text,
  clear_note      text
);
create index if not exists lps_constraints_open on lps_constraints (project_id, stage_code) where status = 'open';
alter table lps_constraints enable row level security;
drop policy if exists "lps_constraints_read" on lps_constraints;
create policy "lps_constraints_read" on lps_constraints for select using (can_view_project(project_id));
revoke insert, update, delete on lps_constraints from anon, authenticated;

create or replace function add_constraint(p_project uuid, p_stage text, p_kind text, p_description text, p_owner uuid, p_need_by date)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_job text;
begin
  if not can_view_project(p_project) then raise exception 'You cannot see this job card.'; end if;
  if p_kind not in ('material', 'design', 'approval', 'payment', 'customer', 'manpower', 'equipment', 'site', 'information', 'other') then raise exception 'Choose what kind of constraint it is.'; end if;
  if coalesce(length(btrim(p_description)), 0) < 5 then raise exception 'Say what is missing.'; end if;
  if p_stage is not null and not exists (select 1 from project_stage_history where project_id = p_project and stage_code = p_stage) then raise exception 'Milestone not found on this job card.'; end if;
  if p_owner is not null and not exists (select 1 from profiles where id = p_owner and status = 'active') then raise exception 'Choose an active staff member as owner.'; end if;
  insert into lps_constraints (project_id, stage_code, kind, description, owner_id, need_by, created_by, created_by_name)
    values (p_project, p_stage, p_kind, left(btrim(p_description), 300), coalesce(p_owner, auth.uid()), p_need_by, auth.uid(), my_name())
    returning id into v_id;
  select coalesce(job_number, project_number) into v_job from projects where id = p_project;
  if coalesce(p_owner, auth.uid()) <> auth.uid() then
    insert into notifications (user_id, type, title, message, link)
      values (p_owner, 'constraint', 'Constraint to clear: ' || coalesce(v_job, 'job card'),
              left(btrim(p_description), 200) || coalesce(' · needed by ' || to_char(p_need_by, 'DD Mon'), ''), '/staff/projects/' || p_project);
  end if;
  return v_id;
end;$$;

create or replace function clear_constraint(p_id uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare k lps_constraints;
begin
  select * into k from lps_constraints where id = p_id for update;
  if not found then raise exception 'Constraint not found.'; end if;
  if not (coalesce(k.owner_id = auth.uid(), false) or coalesce(k.created_by = auth.uid(), false) or can_plan_project(k.project_id)) then raise exception 'The owner, the person who raised it or a planner clears it.'; end if;
  if k.status = 'cleared' then raise exception 'It is already cleared.'; end if;
  if coalesce(length(btrim(p_note)), 0) < 3 then raise exception 'Say how it was cleared.'; end if;
  update lps_constraints set status = 'cleared', cleared_at = now(), cleared_by_name = my_name(), clear_note = left(btrim(p_note), 200) where id = p_id;
end;$$;

-- ═══ Last Planner: weekly work plan ═══
create table if not exists lps_commitments (
  id              uuid primary key default gen_random_uuid(),
  week_start      date not null,
  day             date not null,
  project_id      uuid references projects(id) on delete cascade,
  stage_code      text,
  description     text not null,
  owner_id        uuid not null references profiles(id) on delete cascade,
  crew            uuid[] not null default '{}',
  status          text not null default 'planned' check (status in ('planned', 'done', 'not_done')),
  reason          text check (reason is null or reason in ('material', 'previous_work', 'manpower', 'equipment', 'weather', 'customer',
                                                         'approval', 'design', 'payment', 'priority_change', 'other')),
  reason_note     text,
  created_by      uuid references profiles(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default now(),
  closed_at       timestamptz,
  closed_by_name  text
);
create index if not exists lps_commitments_week on lps_commitments (week_start);
alter table lps_commitments enable row level security;
drop policy if exists "lps_commitments_read" on lps_commitments;
create policy "lps_commitments_read" on lps_commitments for select using (is_staff());
revoke insert, update, delete on lps_commitments from anon, authenticated;

create or replace function add_commitment(p_day date, p_project uuid, p_stage text, p_description text, p_owner uuid, p_crew uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare cfg jsonb := planning_cfg();
        today date := (now() at time zone 'Asia/Kolkata')::date;
        v_id uuid; v_status text; open_n int; per_day int; mx int := coalesce((cfg ->> 'max_per_person_day')::int, 3);
        u uuid; v_job text;
begin
  if not can_plan() then raise exception 'Weekly plans are made by the CEO, admin managers, Sr / Jr Admin Managers and Project Managers.'; end if;
  if p_day is null or p_day < week_monday(today) then raise exception 'Plan this week or a later week.'; end if;
  if p_day > today + 42 then raise exception 'Plan at most 6 weeks ahead (use the look-ahead for later work).'; end if;
  if coalesce(length(btrim(p_description)), 0) < 5 then raise exception 'Say what will be done.'; end if;
  if not exists (select 1 from profiles where id = p_owner and status = 'active') then raise exception 'Choose who promises the work.'; end if;
  if p_project is not null then
    select status, coalesce(job_number, project_number) into v_status, v_job from projects where id = p_project;
    if v_status is null then raise exception 'Job card not found.'; end if;
    if v_status in ('completed', 'cancelled') then raise exception 'This job card is closed.'; end if;
    if p_stage is not null and not exists (select 1 from project_stage_history where project_id = p_project and stage_code = p_stage and status not in ('completed', 'skipped')) then
      raise exception 'That milestone is already done or not on this job card.';
    end if;
    -- make ready first: no promise on work that still has an open constraint
    select count(*) into open_n from lps_constraints
     where project_id = p_project and status = 'open'
       and (stage_code = p_stage or (stage_code is null and (need_by is null or need_by <= p_day)));
    if open_n > 0 then
      raise exception 'Not ready: % open constraint(s) on this work. Clear them first (Last Planner: only promise work that can be done).', open_n;
    end if;
  elsif p_stage is not null then
    raise exception 'Choose the job card for this milestone.';
  end if;
  if mx > 0 then
    foreach u in array array_prepend(p_owner, coalesce(p_crew, '{}'::uuid[])) loop
      select count(*) into per_day from lps_commitments where day = p_day and (owner_id = u or u = any (crew));
      if per_day >= mx then
        raise exception '% already has % promises on %. Level the load: move one, or choose someone else.',
          (select full_name from profiles where id = u), per_day, to_char(p_day, 'Dy DD Mon');
      end if;
    end loop;
  end if;
  insert into lps_commitments (week_start, day, project_id, stage_code, description, owner_id, crew, created_by, created_by_name)
    values (week_monday(p_day), p_day, p_project, p_stage, left(btrim(p_description), 300), p_owner,
            array(select distinct x from unnest(coalesce(p_crew, '{}'::uuid[])) x where x <> p_owner), auth.uid(), my_name())
    returning id into v_id;
  insert into notifications (user_id, type, title, message, link)
    select x, 'weekly_plan', 'Weekly plan: ' || to_char(p_day, 'Dy DD Mon'),
           left(btrim(p_description), 160) || coalesce(' · ' || v_job, ''), '/staff/planning'
      from unnest(array_prepend(p_owner, coalesce(p_crew, '{}'::uuid[]))) x where x <> auth.uid();
  return v_id;
end;$$;

create or replace function close_commitment(p_id uuid, p_done boolean, p_reason text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare k lps_commitments; today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into k from lps_commitments where id = p_id for update;
  if not found then raise exception 'Promise not found.'; end if;
  if not (coalesce(k.owner_id = auth.uid(), false) or coalesce(auth.uid() = any (k.crew), false) or can_plan()) then raise exception 'The person who promised it, the crew or a planner closes it.'; end if;
  if k.week_start < week_monday(today) - 7 then raise exception 'That week is closed (promises are closed by the end of the next week).'; end if;
  if not p_done and k.day > today then raise exception 'A promise can be marked not done on or after its day.'; end if;
  if not p_done and p_reason is null then raise exception 'Choose why it was not done.'; end if;
  if not p_done and p_reason not in ('material', 'previous_work', 'manpower', 'equipment', 'weather', 'customer', 'approval', 'design', 'payment', 'priority_change', 'other') then
    raise exception 'Choose why it was not done.';
  end if;
  if not p_done and p_reason = 'other' and coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say why it was not done.'; end if;
  update lps_commitments set status = case when p_done then 'done' else 'not_done' end,
         reason = case when p_done then null else p_reason end, reason_note = nullif(left(btrim(coalesce(p_note, '')), 200), ''),
         closed_at = now(), closed_by_name = my_name()
   where id = p_id;
end;$$;

-- The week: promises, PPC and each person's load
create or replace function weekly_plan(p_week date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w date := week_monday(coalesce(p_week, (now() at time zone 'Asia/Kolkata')::date));
        cfg jsonb := planning_cfg();
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  return jsonb_build_object(
    'week_start', w, 'can_plan', can_plan(), 'me', auth.uid(),
    'max_per_day', coalesce((cfg ->> 'max_per_person_day')::int, 3), 'ppc_target', coalesce((cfg ->> 'ppc_target')::int, 80),
    'rows', coalesce((select jsonb_agg(to_jsonb(k) || jsonb_build_object(
               'owner_name', o.full_name,
               'crew_names', (select coalesce(jsonb_agg(c.full_name), '[]'::jsonb) from profiles c where c.id = any (k.crew)),
               'job', coalesce(p.job_number, p.project_number), 'customer', p.customer_name,
               'stage_name', (select s.stage_name from project_stage_history s where s.project_id = k.project_id and s.stage_code = k.stage_code))
               order by k.day, o.full_name)
             from lps_commitments k join profiles o on o.id = k.owner_id left join projects p on p.id = k.project_id
            where k.week_start = w), '[]'::jsonb),
    'ppc', (select jsonb_build_object('planned', count(*), 'done', count(*) filter (where status = 'done'),
                     'not_done', count(*) filter (where status = 'not_done'), 'open', count(*) filter (where status = 'planned'),
                     'pct', case when count(*) filter (where status <> 'planned') > 0
                                 then round(100.0 * count(*) filter (where status = 'done') / count(*) filter (where status <> 'planned')) end)
              from lps_commitments where week_start = w),
    'load', coalesce((select jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.full_name, 'designation', pr.designation,
               'field', is_field_crew(pr.designation),
               'days', (select jsonb_agg(jsonb_build_object('day', d::date,
                          'promises', (select count(*) from lps_commitments k where k.day = d::date and (k.owner_id = pr.id or pr.id = any (k.crew))),
                          'tasks', (select count(*) from tasks t where t.assigned_to = pr.id and t.due_date = d::date and t.status not in ('cancelled'))) order by d)
                        from generate_series(w, w + 6, interval '1 day') d))
               order by is_field_crew(pr.designation) desc, pr.full_name)
             from profiles pr where pr.status = 'active' and pr.role <> 'admin'), '[]'::jsonb));
end;$$;

-- Look-ahead: open milestones starting in the next N weeks on running jobs, with their constraints
create or replace function lookahead(p_weeks int default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare wk int := greatest(1, least(12, coalesce(p_weeks, (planning_cfg() ->> 'lookahead_weeks')::int, 6)));
        today date := (now() at time zone 'Asia/Kolkata')::date;
        res jsonb := '[]'::jsonb; p record; c jsonb; x jsonb;
begin
  if not can_plan() then raise exception 'The look-ahead is for the planners.'; end if;
  for p in select id, coalesce(job_number, project_number) job, customer_name, capacity_kwp from projects
            where status in ('planning', 'in_progress', 'on_hold') order by start_date nulls last loop
    c := cpm_calc(p.id);
    for x in select v from jsonb_array_elements(c -> 'stages') v
              where v ->> 'status' not in ('completed', 'skipped') and not (v ->> 'subsidy')::boolean
                and (v ->> 'es')::date <= today + wk * 7 loop
      res := res || jsonb_build_array(x || jsonb_build_object(
        'project_id', p.id, 'job', p.job, 'customer', p.customer_name, 'kw', p.capacity_kwp,
        'days_late', c -> 'days_late',
        'constraints', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'kind', k.kind, 'description', k.description,
                          'need_by', k.need_by, 'owner_name', o.full_name, 'stage_code', k.stage_code))
                          from lps_constraints k left join profiles o on o.id = k.owner_id
                         where k.project_id = p.id and k.status = 'open' and (k.stage_code = x ->> 'code' or k.stage_code is null)), '[]'::jsonb)));
    end loop;
  end loop;
  return jsonb_build_object('weeks', wk, 'rows', coalesce((select jsonb_agg(v order by (v ->> 'es')::date, (v ->> 'float')::int nulls last)
                                                            from jsonb_array_elements(res) v), '[]'::jsonb));
end;$$;

-- PPC trend, by person, by job and the reasons (Pareto)
create or replace function ppc_report(p_weeks int default 12)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare from_w date := week_monday((now() at time zone 'Asia/Kolkata')::date) - 7 * (greatest(1, least(52, coalesce(p_weeks, 12))) - 1);
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  return jsonb_build_object(
    'target', coalesce((planning_cfg() ->> 'ppc_target')::int, 80),
    'weeks', coalesce((select jsonb_agg(jsonb_build_object('week', w, 'planned', n, 'done', dn, 'closed', cl,
                        'pct', case when cl > 0 then round(100.0 * dn / cl) end) order by w)
                        from (select week_start w, count(*) n, count(*) filter (where status = 'done') dn, count(*) filter (where status <> 'planned') cl
                                from lps_commitments where week_start >= from_w group by 1) x), '[]'::jsonb),
    'people', coalesce((select jsonb_agg(jsonb_build_object('name', pr.full_name, 'closed', cl, 'done', dn, 'pct', round(100.0 * dn / cl)) order by round(100.0 * dn / cl), cl desc)
                        from (select owner_id, count(*) filter (where status <> 'planned') cl, count(*) filter (where status = 'done') dn
                                from lps_commitments where week_start >= from_w group by 1) x
                        join profiles pr on pr.id = x.owner_id where cl > 0), '[]'::jsonb),
    'jobs', coalesce((select jsonb_agg(jsonb_build_object('project_id', p.id, 'job', coalesce(p.job_number, p.project_number), 'customer', p.customer_name,
                        'closed', cl, 'done', dn, 'pct', round(100.0 * dn / cl)) order by round(100.0 * dn / cl), cl desc)
                        from (select project_id, count(*) filter (where status <> 'planned') cl, count(*) filter (where status = 'done') dn
                                from lps_commitments where week_start >= from_w and project_id is not null group by 1) x
                        join projects p on p.id = x.project_id where cl > 0), '[]'::jsonb),
    'reasons', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'n', n) order by n desc)
                        from (select reason, count(*) n from lps_commitments where week_start >= from_w and status = 'not_done' group by 1) x), '[]'::jsonb));
end;$$;

create or replace function set_planning_settings(p_data jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare d jsonb := '{}'::jsonb; k text; v jsonb;
begin
  if not is_admin() then raise exception 'Only the CEO changes the planning settings.'; end if;
  if p_data ? 'lookahead_weeks' then
    if not ((p_data ->> 'lookahead_weeks')::int between 1 and 12) then raise exception 'Look-ahead: 1–12 weeks.'; end if;
    d := d || jsonb_build_object('lookahead_weeks', (p_data ->> 'lookahead_weeks')::int);
  end if;
  if p_data ? 'ppc_target' then
    if not ((p_data ->> 'ppc_target')::int between 10 and 100) then raise exception 'PPC target: 10–100%%.'; end if;
    d := d || jsonb_build_object('ppc_target', (p_data ->> 'ppc_target')::int);
  end if;
  if p_data ? 'max_per_person_day' then
    if not ((p_data ->> 'max_per_person_day')::int between 0 and 10) then raise exception 'Promises a day: 0–10 (0 = no limit).'; end if;
    d := d || jsonb_build_object('max_per_person_day', (p_data ->> 'max_per_person_day')::int);
  end if;
  if p_data ? 'cpm' then
    for k, v in select * from jsonb_each(p_data -> 'cpm') loop
      if jsonb_typeof(v -> 'dur') <> 'number' or (v ->> 'dur')::numeric < 0 or (v ->> 'dur')::numeric > 365 then raise exception 'Duration of %: 0–365 days.', k; end if;
      if jsonb_typeof(coalesce(v -> 'deps', '[]'::jsonb)) <> 'array' then raise exception 'What % waits for must be a list.', k; end if;
    end loop;
    d := d || jsonb_build_object('cpm', (planning_cfg() -> 'cpm') || (p_data -> 'cpm'));
  end if;
  update business_settings set data = data || d, updated_by = auth.uid(), updated_at = now() where key = 'planning';
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'planning_settings', 'business_settings', 'planning', left(d::text, 300));
end;$$;

revoke all on function project_cpm(uuid), set_stage_plan(uuid, text, int, text[]), apply_cpm_dates(uuid),
  add_constraint(uuid, text, text, text, uuid, date), clear_constraint(uuid, text),
  add_commitment(date, uuid, text, text, uuid, uuid[]), close_commitment(uuid, boolean, text, text),
  weekly_plan(date), lookahead(int), ppc_report(int), set_planning_settings(jsonb) from public, anon;
grant execute on function project_cpm(uuid), set_stage_plan(uuid, text, int, text[]), apply_cpm_dates(uuid),
  add_constraint(uuid, text, text, text, uuid, date), clear_constraint(uuid, text),
  add_commitment(date, uuid, text, text, uuid, uuid[]), close_commitment(uuid, boolean, text, text),
  weekly_plan(date), lookahead(int), ppc_report(int), set_planning_settings(jsonb) to authenticated;
grant execute on function can_plan(), planning_cfg(), week_monday(date) to authenticated;

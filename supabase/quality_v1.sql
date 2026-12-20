-- Quality assurance: ISO 9001 principles + Six Sigma (GIOMS · Quality) (20 Dec 2026)
--
-- ISO 9001 (8.6 release, 10.2 nonconformity and corrective action, 9.1 measurement)
--   · Stage inspections: a checklist per installation stage (material receipt, structure, panels, inverter &
--     electrical, pre-commissioning tests; CEO-editable). Each item Pass / Fail / Not applicable; critical items
--     cannot be "not applicable"; a fail needs a note. Commissioning keeps its own checklist (growth_v1.sql).
--   · Release gate: on jobs started on or after 'quality'.applies_from, a stage with a checklist cannot be marked
--     done until its latest inspection passed (the CEO may override; the gate can be switched off).
--   · A failed inspection opens a non-conformance report (NCR) automatically.
--   · NCR: open → action (5-Whys root cause, 6M cause category, corrective + preventive action, owner, due date)
--     → verify (action done, rework cost) → closed (verified effective by someone other than the owner), or back
--     to action if it was not effective. Raised by anyone (inspection, customer complaint, service visit,
--     supplier, internal audit, staff). Never deleted; managers may cancel with a reason.
-- Six Sigma (measure)
--   · First-time-right % (first inspection passed), defects per million opportunities (each checklist item
--     checked is an opportunity, each failed item a defect), sigma level (with the usual 1.5σ shift),
--     a monthly p-chart (defect rate with 3σ control limits), Pareto of defect categories and 6M causes,
--     cost of poor quality, and escaped defects (installation-fix / breakdown service tickets within a year
--     of the job's commissioning).
-- Needs workflow_v2.sql, growth_v1.sql, service_v1.sql and planning_v1.sql. Safe to run more than once.

insert into business_settings (key, data) values ('quality', jsonb_build_object(
  'gate', true, 'applies_from', (now() at time zone 'Asia/Kolkata')::date + 1, 'ncr_due_days', 3,
  'checklists', jsonb_build_object(
    'material_delivery', jsonb_build_array(
      jsonb_build_object('key', 'qty_match',      'label', 'Quantities match the BOM and the delivery challan', 'critical', true),
      jsonb_build_object('key', 'panel_damage',   'label', 'Panels free of cracks, chips, broken glass and bent frames', 'critical', true),
      jsonb_build_object('key', 'panel_spec',     'label', 'Panel make, model and Wp as ordered (ALMM / DCR as quoted); serial numbers recorded', 'critical', true),
      jsonb_build_object('key', 'inverter_spec',  'label', 'Inverter make, model and kW as ordered; no transit damage', 'critical', true),
      jsonb_build_object('key', 'bos_spec',       'label', 'Cables, MC4, ACDB / DCDB, earthing and LA material of the specified make and size', 'critical', false),
      jsonb_build_object('key', 'storage',        'label', 'Material stored safely and covered at site', 'critical', false)),
    'structure_work', jsonb_build_array(
      jsonb_build_object('key', 'layout',         'label', 'Layout, tilt and orientation as per the approved design', 'critical', true),
      jsonb_build_object('key', 'anchoring',      'label', 'Anchors / fasteners or ballast as per design; all bolts tightened', 'critical', true),
      jsonb_build_object('key', 'waterproof',     'label', 'Roof penetrations sealed (RCC) or sheet fasteners sealed (shed); no leak', 'critical', true),
      jsonb_build_object('key', 'corrosion',      'label', 'Members free of cuts and rust; cut ends touched up with zinc paint', 'critical', false),
      jsonb_build_object('key', 'level',          'label', 'Rails level and aligned; legs plumb', 'critical', false),
      jsonb_build_object('key', 'access',         'label', 'No new shading from the structure; walkway and cleaning access left', 'critical', false)),
    'panel_installation', jsonb_build_array(
      jsonb_build_object('key', 'clamps',         'label', 'Clamps at the maker''s positions and torqued', 'critical', true),
      jsonb_build_object('key', 'strings',        'label', 'String sizes as per design; Voc within the inverter limit', 'critical', true),
      jsonb_build_object('key', 'mc4',            'label', 'MC4 connectors of one make, fully crimped and locked', 'critical', true),
      jsonb_build_object('key', 'no_damage',      'label', 'No cracked or scratched panels; nobody walked on the panels', 'critical', false),
      jsonb_build_object('key', 'dc_cables',      'label', 'DC cables clipped, UV-protected, in conduit, clear of sharp edges', 'critical', false),
      jsonb_build_object('key', 'labels',         'label', 'Strings labelled', 'critical', false)),
    'inverter_electrical', jsonb_build_array(
      jsonb_build_object('key', 'dcdb',           'label', 'DCDB with fuses, SPD and isolator of the correct rating', 'critical', true),
      jsonb_build_object('key', 'acdb',           'label', 'ACDB with MCB / RCCB and SPD of the correct rating', 'critical', true),
      jsonb_build_object('key', 'earthing',       'label', 'Separate earth pits for DC, AC and LA; resistance below the limit', 'critical', true),
      jsonb_build_object('key', 'la',             'label', 'Lightning arrester covers the array, on its own earth pit', 'critical', true),
      jsonb_build_object('key', 'inverter_mount', 'label', 'Inverter level, ventilated, out of direct rain and sun', 'critical', false),
      jsonb_build_object('key', 'cable_size',     'label', 'AC / DC cable sizes as per design', 'critical', false),
      jsonb_build_object('key', 'signage',        'label', 'Polarity marked; danger boards and labels fixed', 'critical', false)),
    'testing', jsonb_build_array(
      jsonb_build_object('key', 'ir',             'label', 'Insulation resistance of every string recorded, above the limit', 'critical', true),
      jsonb_build_object('key', 'voc_isc',        'label', 'Voc / Isc of every string recorded, within 5% of expected', 'critical', true),
      jsonb_build_object('key', 'polarity',       'label', 'Polarity checked on every string', 'critical', true),
      jsonb_build_object('key', 'earth_values',   'label', 'Earth resistance values recorded', 'critical', false),
      jsonb_build_object('key', 'grid_settings',  'label', 'Inverter grid settings correct; monitoring app connected', 'critical', false),
      jsonb_build_object('key', 'torque_marks',   'label', 'Torque marks on terminals', 'critical', false)))))
on conflict (key) do nothing;

create or replace function quality_cfg()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select data from business_settings where key = 'quality'), '{}'::jsonb);
$$;

-- Who inspects: the planners and the job's admin officer, or site engineers / supervisors / quality staff on the job
create or replace function can_inspect(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select can_plan_project(p_project)
      or (can_view_project(p_project) and exists (select 1 from profiles where id = auth.uid() and status = 'active'
            and coalesce(designation, '') ~* '(engineer|supervisor|quality|inspector)'));
$$;

-- ═══ Inspections ═══
create table if not exists quality_inspections (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references projects(id) on delete cascade,
  stage_code      text not null,
  attempt         int not null,
  items           jsonb not null,           -- [{key, label, critical, result: pass|fail|na, note}]
  passed          boolean not null,
  checked         int not null,             -- items checked (opportunities)
  failed          int not null,             -- items failed (defects)
  photos          text[] not null default '{}',
  notes           text,
  ncr_id          uuid,
  inspected_by    uuid references profiles(id) on delete set null,
  inspected_by_name text,
  inspected_at    timestamptz not null default now()
);
create index if not exists quality_inspections_project on quality_inspections (project_id, stage_code, attempt);
alter table quality_inspections enable row level security;
drop policy if exists "quality_inspections_read" on quality_inspections;
create policy "quality_inspections_read" on quality_inspections for select using (can_view_project(project_id));
revoke insert, update, delete on quality_inspections from anon, authenticated;

-- ═══ Non-conformance reports ═══
create sequence if not exists quality_ncr_seq;
create table if not exists quality_ncrs (
  id                uuid primary key default gen_random_uuid(),
  ncr_number        text unique not null default 'NCR-' || lpad(nextval('quality_ncr_seq')::text, 4, '0'),
  project_id        uuid references projects(id) on delete set null,
  stage_code        text,
  inspection_id     uuid references quality_inspections(id) on delete set null,
  ticket_id         uuid references service_tickets(id) on delete set null,
  source            text not null check (source in ('inspection', 'customer', 'service', 'supplier', 'audit', 'staff')),
  category          text not null check (category in ('workmanship', 'material', 'supplier', 'design', 'electrical', 'structural',
                                                       'waterproofing', 'documentation', 'safety', 'other')),
  severity          text not null check (severity in ('minor', 'major', 'critical')),
  description       text not null,
  containment       text,
  status            text not null default 'open' check (status in ('open', 'action', 'verify', 'closed', 'cancelled')),
  whys              text[] not null default '{}',
  root_cause        text,
  cause_category    text check (cause_category is null or cause_category in ('man', 'machine', 'material', 'method', 'measurement', 'environment')),
  corrective_action text,
  preventive_action text,
  owner_id          uuid references profiles(id) on delete set null,
  due_date          date,
  action_note       text,
  action_done_at    timestamptz,
  rework_cost       numeric not null default 0 check (rework_cost >= 0),
  verified_by       uuid references profiles(id) on delete set null,
  verified_by_name  text,
  verify_note       text,
  closed_at         timestamptz,
  reopened          int not null default 0,
  cancel_reason     text,
  raised_by         uuid references profiles(id) on delete set null,
  raised_by_name    text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists quality_ncrs_status on quality_ncrs (status);
alter table quality_ncrs enable row level security;
drop policy if exists "quality_ncrs_read" on quality_ncrs;
create policy "quality_ncrs_read" on quality_ncrs for select using (is_staff() and (project_id is null or can_view_project(project_id) or can_plan() or raised_by = auth.uid() or owner_id = auth.uid()));
revoke insert, update, delete on quality_ncrs from anon, authenticated;

create or replace function ncr_new(p_project uuid, p_stage text, p_source text, p_category text, p_severity text, p_description text,
                                   p_containment text, p_ticket uuid, p_inspection uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_officer uuid;
begin
  insert into quality_ncrs (project_id, stage_code, source, category, severity, description, containment, ticket_id, inspection_id,
                            due_date, raised_by, raised_by_name)
    values (p_project, p_stage, p_source, p_category, p_severity, left(btrim(p_description), 1000), nullif(left(btrim(coalesce(p_containment, '')), 500), ''),
            p_ticket, p_inspection, (now() at time zone 'Asia/Kolkata')::date + coalesce((quality_cfg() ->> 'ncr_due_days')::int, 3),
            auth.uid(), my_name())
    returning id into v_id;
  -- tell the job's admin officer, or the managers
  select admin_officer_id into v_officer from projects where id = p_project;
  insert into notifications (user_id, type, title, message, link)
    select u, 'ncr', 'Non-conformance raised (' || p_severity || ')', left(btrim(p_description), 180), '/staff/quality?ncr=' || v_id
      from (select v_officer u where v_officer is not null
            union select id from profiles where status = 'active' and role in ('admin', 'task_manager') and v_officer is null) x
     where u is distinct from auth.uid();
  return v_id;
end;$$;
revoke all on function ncr_new(uuid, text, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;

create or replace function submit_inspection(p_project uuid, p_stage text, p_results jsonb, p_photos text[], p_notes text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare list jsonb := quality_cfg() -> 'checklists' -> p_stage;
        it jsonb; res text; note text; items jsonb := '[]'::jsonb; nfail int := 0; ncheck int := 0; crit_fail boolean := false;
        v_attempt int; v_id uuid; v_ncr uuid; failed_labels text[] := '{}'; v_status text;
begin
  if not can_inspect(p_project) then raise exception 'Inspections are done by the planners, the job''s admin officer, or site engineers / supervisors on the job.'; end if;
  if list is null or jsonb_array_length(list) = 0 then raise exception 'There is no inspection checklist for this stage.'; end if;
  select status into v_status from project_stage_history where project_id = p_project and stage_code = p_stage;
  if v_status is null then raise exception 'Milestone not found on this job card.'; end if;
  if v_status = 'skipped' then raise exception 'This milestone is skipped on this job.'; end if;
  for it in select * from jsonb_array_elements(list) loop
    res := p_results -> (it ->> 'key') ->> 'result';
    note := nullif(btrim(coalesce(p_results -> (it ->> 'key') ->> 'note', '')), '');
    if res is null or res not in ('pass', 'fail', 'na') then raise exception 'Answer every item: "%"', it ->> 'label'; end if;
    if res = 'na' and (it ->> 'critical')::boolean then raise exception '"%" is a critical item: it cannot be not applicable.', it ->> 'label'; end if;
    if res = 'fail' and coalesce(length(note), 0) < 3 then raise exception 'Say what is wrong with "%".', it ->> 'label'; end if;
    if res <> 'na' then ncheck := ncheck + 1; end if;
    if res = 'fail' then
      nfail := nfail + 1; failed_labels := failed_labels || ((it ->> 'label') || coalesce(': ' || note, ''));
      if (it ->> 'critical')::boolean then crit_fail := true; end if;
    end if;
    items := items || jsonb_build_array(it || jsonb_build_object('result', res, 'note', note));
  end loop;
  select coalesce(max(attempt), 0) + 1 into v_attempt from quality_inspections where project_id = p_project and stage_code = p_stage;
  insert into quality_inspections (project_id, stage_code, attempt, items, passed, checked, failed, photos, notes, inspected_by, inspected_by_name)
    values (p_project, p_stage, v_attempt, items, nfail = 0, ncheck, nfail, coalesce(p_photos[1:12], '{}'), nullif(left(btrim(coalesce(p_notes, '')), 500), ''),
            auth.uid(), my_name())
    returning id into v_id;
  if nfail > 0 then
    v_ncr := ncr_new(p_project, p_stage, 'inspection', 'workmanship', case when crit_fail then 'major' else 'minor' end,
                     'Inspection of "' || (select stage_name from project_stage_history where project_id = p_project and stage_code = p_stage)
                       || '" failed (attempt ' || v_attempt || '): ' || array_to_string(failed_labels, '; '),
                     null, null, v_id);
    update quality_inspections set ncr_id = v_ncr where id = v_id;
  end if;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'inspection', 'projects', p_project::text, p_stage || ' attempt ' || v_attempt || ': ' || case when nfail = 0 then 'passed' else nfail || ' item(s) failed' end);
  return jsonb_build_object('id', v_id, 'passed', nfail = 0, 'attempt', v_attempt, 'failed', nfail, 'ncr_id', v_ncr);
end;$$;

-- Release gate on the milestone
create or replace function quality_gate()
returns trigger language plpgsql security definer set search_path = public as $$
declare cfg jsonb := quality_cfg(); st date; ok boolean;
begin
  if new.status is not distinct from old.status or new.status <> 'completed' then return new; end if;
  if auth.uid() is null or is_ceo() or not coalesce((cfg ->> 'gate')::boolean, false) then return new; end if;
  if (cfg -> 'checklists' -> new.stage_code) is null then return new; end if;
  select coalesce(start_date, (created_at at time zone 'Asia/Kolkata')::date) into st from projects where id = new.project_id;
  if st < coalesce((cfg ->> 'applies_from')::date, '2999-01-01'::date) then return new; end if;
  select passed into ok from quality_inspections where project_id = new.project_id and stage_code = new.stage_code order by attempt desc limit 1;
  if ok is null then raise exception 'INSPECT FIRST: "%" needs a passed quality inspection before it is marked done.', new.stage_name; end if;
  if not ok then raise exception 'INSPECT FIRST: the last inspection of "%" failed. Fix it and inspect again.', new.stage_name; end if;
  return new;
end;$$;
drop trigger if exists zz_quality_gate on project_stage_history;
create trigger zz_quality_gate before update on project_stage_history for each row execute function quality_gate();

-- ═══ NCR workflow ═══
create or replace function raise_ncr(p_project uuid, p_stage text, p_source text, p_category text, p_severity text,
                                     p_description text, p_containment text, p_ticket uuid)
returns uuid language plpgsql security definer set search_path = public as $$
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  if p_project is not null and not can_view_project(p_project) then raise exception 'You cannot see this job card.'; end if;
  if p_source not in ('customer', 'service', 'supplier', 'audit', 'staff') then raise exception 'Choose where the problem was found.'; end if;
  if p_category not in ('workmanship', 'material', 'supplier', 'design', 'electrical', 'structural', 'waterproofing', 'documentation', 'safety', 'other') then raise exception 'Choose the kind of problem.'; end if;
  if p_severity not in ('minor', 'major', 'critical') then raise exception 'Choose how serious it is.'; end if;
  if coalesce(length(btrim(p_description)), 0) < 10 then raise exception 'Describe the problem (what, where, how much).'; end if;
  return ncr_new(p_project, p_stage, p_source, p_category, p_severity, p_description, p_containment, p_ticket, null);
end;$$;

create or replace function ncr_analyse(p_id uuid, p_whys text[], p_root text, p_cause text, p_category text, p_corrective text,
                                       p_preventive text, p_owner uuid, p_due date)
returns void language plpgsql security definer set search_path = public as $$
declare n quality_ncrs; w text[];
begin
  select * into n from quality_ncrs where id = p_id for update;
  if not found then raise exception 'NCR not found.'; end if;
  if not (can_plan() or coalesce(n.owner_id = auth.uid(), false)) then raise exception 'The planners or the NCR owner record the root cause and action.'; end if;
  if n.status not in ('open', 'action') then raise exception 'This NCR is %.', n.status; end if;
  w := array(select left(btrim(x), 300) from unnest(coalesce(p_whys, '{}'::text[])) x where coalesce(length(btrim(x)), 0) > 0);
  if array_length(w, 1) is null or array_length(w, 1) < 2 then raise exception 'Ask "why?" at least twice (5-Whys) to reach the root cause.'; end if;
  if coalesce(length(btrim(p_root)), 0) < 10 then raise exception 'Write the root cause.'; end if;
  if p_cause not in ('man', 'machine', 'material', 'method', 'measurement', 'environment') then raise exception 'Choose the cause category (6M).'; end if;
  if coalesce(length(btrim(p_corrective)), 0) < 10 then raise exception 'Write the corrective action (what will be done so it does not happen again).'; end if;
  if not exists (select 1 from profiles where id = p_owner and status = 'active') then raise exception 'Choose who owns the action.'; end if;
  if p_due is null or p_due < (now() at time zone 'Asia/Kolkata')::date then raise exception 'Choose a due date (today or later).'; end if;
  update quality_ncrs set whys = w[1:5], root_cause = left(btrim(p_root), 500), cause_category = p_cause,
         category = coalesce(nullif(p_category, ''), category), corrective_action = left(btrim(p_corrective), 1000),
         preventive_action = nullif(left(btrim(coalesce(p_preventive, '')), 1000), ''), owner_id = p_owner, due_date = p_due,
         status = 'action', updated_at = now()
   where id = p_id;
  if p_owner <> auth.uid() then
    insert into notifications (user_id, type, title, message, link)
      values (p_owner, 'ncr', n.ncr_number || ': corrective action for you, due ' || to_char(p_due, 'DD Mon'), left(btrim(p_corrective), 180), '/staff/quality?ncr=' || p_id);
  end if;
end;$$;

create or replace function ncr_action_done(p_id uuid, p_note text, p_rework_cost numeric)
returns void language plpgsql security definer set search_path = public as $$
declare n quality_ncrs;
begin
  select * into n from quality_ncrs where id = p_id for update;
  if not found then raise exception 'NCR not found.'; end if;
  if not (coalesce(n.owner_id = auth.uid(), false) or can_plan()) then raise exception 'The action owner or a planner marks it done.'; end if;
  if n.status <> 'action' then raise exception 'Record the root cause and action first.'; end if;
  if coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say what was done.'; end if;
  if coalesce(p_rework_cost, 0) < 0 then raise exception 'The rework cost cannot be negative.'; end if;
  update quality_ncrs set status = 'verify', action_note = left(btrim(p_note), 1000), action_done_at = now(),
         rework_cost = coalesce(p_rework_cost, 0), updated_at = now() where id = p_id;
end;$$;

create or replace function ncr_verify(p_id uuid, p_effective boolean, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare n quality_ncrs;
begin
  select * into n from quality_ncrs where id = p_id for update;
  if not found then raise exception 'NCR not found.'; end if;
  if not can_plan() then raise exception 'A planner verifies the action.'; end if;
  if coalesce(n.owner_id = auth.uid(), false) and not is_admin() then raise exception 'Someone other than the action owner verifies it.'; end if;
  if n.status <> 'verify' then raise exception 'The action is not done yet.'; end if;
  if coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say how you checked it.'; end if;
  if p_effective then
    update quality_ncrs set status = 'closed', verified_by = auth.uid(), verified_by_name = my_name(), verify_note = left(btrim(p_note), 500),
           closed_at = now(), updated_at = now() where id = p_id;
  else
    update quality_ncrs set status = 'action', reopened = reopened + 1, verify_note = left(btrim(p_note), 500),
           due_date = greatest(due_date, (now() at time zone 'Asia/Kolkata')::date + 3), updated_at = now() where id = p_id;
  end if;
  insert into notifications (user_id, type, title, message, link)
    select u, 'ncr', n.ncr_number || case when p_effective then ' closed: action verified' else ': action not effective, do it again' end,
           left(btrim(p_note), 180), '/staff/quality?ncr=' || p_id
      from (select n.owner_id u union select n.raised_by) x where u is not null and u <> auth.uid();
end;$$;

create or replace function ncr_cancel(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_manager() then raise exception 'Only the CEO or an admin manager cancels an NCR.'; end if;
  if coalesce(length(btrim(p_reason)), 0) < 5 then raise exception 'Say why it is cancelled.'; end if;
  update quality_ncrs set status = 'cancelled', cancel_reason = left(btrim(p_reason), 300), updated_at = now()
   where id = p_id and status not in ('closed', 'cancelled');
  if not found then raise exception 'NCR not found or already closed.'; end if;
end;$$;

-- ═══ On the job card ═══
create or replace function project_quality(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cfg jsonb := quality_cfg();
begin
  if not can_view_project(p_project) then raise exception 'You cannot see this job card.'; end if;
  return jsonb_build_object(
    'can_inspect', can_inspect(p_project),
    'gated', coalesce((cfg ->> 'gate')::boolean, false)
             and (select coalesce(start_date, (created_at at time zone 'Asia/Kolkata')::date) from projects where id = p_project)
                 >= coalesce((cfg ->> 'applies_from')::date, '2999-01-01'::date),
    'stages', coalesce((select jsonb_agg(jsonb_build_object('code', s.stage_code, 'name', s.stage_name, 'status', s.status,
                 'checklist', cfg -> 'checklists' -> s.stage_code,
                 'inspections', coalesce((select jsonb_agg(to_jsonb(i) order by i.attempt desc) from quality_inspections i
                                           where i.project_id = p_project and i.stage_code = s.stage_code), '[]'::jsonb))
                 order by s.sort_order)
               from project_stage_history s where s.project_id = p_project and cfg -> 'checklists' ? s.stage_code and s.status <> 'skipped'), '[]'::jsonb),
    'ncrs', coalesce((select jsonb_agg(to_jsonb(n) || jsonb_build_object('owner_name', o.full_name) order by n.created_at desc)
               from quality_ncrs n left join profiles o on o.id = n.owner_id where n.project_id = p_project), '[]'::jsonb));
end;$$;

-- ═══ Six Sigma dashboard ═══
-- Sigma level (short-term, with the 1.5σ shift) from defects per million opportunities
create or replace function sigma_level(p_dpmo numeric)
returns numeric language plpgsql immutable as $$
declare pts numeric[][] := array[[933193, 0], [691462, 1], [308538, 2], [66807, 3], [6210, 4], [233, 5], [3.4, 6]];
        i int;
begin
  if p_dpmo is null then return null; end if;
  if p_dpmo >= 933193 then return 0; end if;
  if p_dpmo <= 3.4 then return 6; end if;
  for i in 1 .. 6 loop
    if p_dpmo <= pts[i][1] and p_dpmo >= pts[i + 1][1] then
      return round(pts[i][2] + (ln(pts[i][1]) - ln(p_dpmo)) / (ln(pts[i][1]) - ln(pts[i + 1][1])), 2);
    end if;
  end loop;
  return null;
end;$$;

create or replace function quality_dashboard(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f date := coalesce(p_from, (now() at time zone 'Asia/Kolkata')::date - 90);
        t date := coalesce(p_to, (now() at time zone 'Asia/Kolkata')::date);
        today date := (now() at time zone 'Asia/Kolkata')::date;
        opp int; dfx int; pbar numeric;
begin
  if not can_plan() then raise exception 'The quality dashboard is for the CEO and the planners.'; end if;
  select coalesce(sum(checked), 0), coalesce(sum(failed), 0) into opp, dfx from quality_inspections
   where (inspected_at at time zone 'Asia/Kolkata')::date between f and t;
  select case when sum(checked) > 0 then sum(failed)::numeric / sum(checked) end into pbar from quality_inspections
   where inspected_at >= date_trunc('month', today - interval '11 months');
  return jsonb_build_object(
    'from', f, 'to', t,
    'inspections', (select count(*) from quality_inspections where (inspected_at at time zone 'Asia/Kolkata')::date between f and t),
    'ftr', (select jsonb_build_object('first', count(*), 'passed', count(*) filter (where passed),
                     'pct', case when count(*) > 0 then round(100.0 * count(*) filter (where passed) / count(*), 1) end)
              from quality_inspections where attempt = 1 and (inspected_at at time zone 'Asia/Kolkata')::date between f and t),
    'ftr_by_stage', coalesce((select jsonb_agg(jsonb_build_object('stage', stage_code, 'first', n, 'passed', p, 'pct', round(100.0 * p / n, 1)) order by round(100.0 * p / n, 1))
                     from (select stage_code, count(*) n, count(*) filter (where passed) p from quality_inspections
                            where attempt = 1 and (inspected_at at time zone 'Asia/Kolkata')::date between f and t group by 1) x), '[]'::jsonb),
    'opportunities', opp, 'defects', dfx,
    'dpmo', case when opp > 0 then round(1000000.0 * dfx / opp) end,
    'sigma', case when opp > 0 then sigma_level(1000000.0 * dfx / opp) end,
    'failed_items', coalesce((select jsonb_agg(jsonb_build_object('label', label, 'n', n) order by n desc)
                     from (select it ->> 'label' label, count(*) n from quality_inspections i, jsonb_array_elements(i.items) it
                            where it ->> 'result' = 'fail' and (i.inspected_at at time zone 'Asia/Kolkata')::date between f and t
                            group by 1 order by 2 desc limit 10) x), '[]'::jsonb),
    'pchart', coalesce((select jsonb_agg(jsonb_build_object('month', m, 'n', n, 'd', d, 'p', round(d::numeric / n, 4),
                         'ucl', round(least(1, pbar + 3 * sqrt(pbar * (1 - pbar) / n)), 4),
                         'lcl', round(greatest(0, pbar - 3 * sqrt(pbar * (1 - pbar) / n)), 4),
                         'out', d::numeric / n > pbar + 3 * sqrt(pbar * (1 - pbar) / n)) order by m)
                     from (select to_char(date_trunc('month', inspected_at at time zone 'Asia/Kolkata'), 'YYYY-MM') m, sum(checked) n, sum(failed) d
                             from quality_inspections where inspected_at >= date_trunc('month', today - interval '11 months')
                            group by 1 having sum(checked) > 0) x), '[]'::jsonb),
    'pbar', round(pbar, 4),
    'ncr', (select jsonb_build_object(
              'raised', count(*) filter (where (created_at at time zone 'Asia/Kolkata')::date between f and t),
              'open', count(*) filter (where status in ('open', 'action', 'verify')),
              'overdue', count(*) filter (where status in ('open', 'action') and due_date < today),
              'closed', count(*) filter (where status = 'closed' and (closed_at at time zone 'Asia/Kolkata')::date between f and t),
              'avg_days_to_close', round(avg(extract(epoch from closed_at - created_at) / 86400) filter (where status = 'closed' and (closed_at at time zone 'Asia/Kolkata')::date between f and t), 1),
              'reopened', count(*) filter (where reopened > 0 and (created_at at time zone 'Asia/Kolkata')::date between f and t),
              'copq', round(coalesce(sum(rework_cost) filter (where status <> 'cancelled' and (created_at at time zone 'Asia/Kolkata')::date between f and t), 0)))
              from quality_ncrs),
    'by_category', coalesce((select jsonb_agg(jsonb_build_object('k', category, 'n', n) order by n desc) from (
                     select category, count(*) n from quality_ncrs where status <> 'cancelled' and (created_at at time zone 'Asia/Kolkata')::date between f and t group by 1) x), '[]'::jsonb),
    'by_cause', coalesce((select jsonb_agg(jsonb_build_object('k', cause_category, 'n', n) order by n desc) from (
                     select cause_category, count(*) n from quality_ncrs where cause_category is not null and status <> 'cancelled'
                        and (created_at at time zone 'Asia/Kolkata')::date between f and t group by 1) x), '[]'::jsonb),
    'by_source', coalesce((select jsonb_agg(jsonb_build_object('k', source, 'n', n) order by n desc) from (
                     select source, count(*) n from quality_ncrs where status <> 'cancelled' and (created_at at time zone 'Asia/Kolkata')::date between f and t group by 1) x), '[]'::jsonb),
    'escaped', (select jsonb_build_object('tickets', count(*), 'jobs', count(distinct tk.project_id))
                  from service_tickets tk join projects p on p.id = tk.project_id
                  left join project_stage_history c on c.project_id = p.id and c.stage_code = 'commissioning'
                 where tk.kind in ('installation_fix', 'breakdown') and tk.status <> 'cancelled'
                   and (tk.created_at at time zone 'Asia/Kolkata')::date between f and t
                   and (tk.created_at at time zone 'Asia/Kolkata')::date <= coalesce(c.actual_date, p.actual_completion, (tk.created_at at time zone 'Asia/Kolkata')::date) + 365),
    'commissioned', (select count(*) from project_stage_history where stage_code = 'commissioning' and status = 'completed' and actual_date between f and t));
end;$$;

create or replace function ncr_list(p_status text default 'open')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(n) || jsonb_build_object('owner_name', o.full_name,
             'job', coalesce(p.job_number, p.project_number), 'customer', p.customer_name,
             'stage_name', (select s.stage_name from project_stage_history s where s.project_id = n.project_id and s.stage_code = n.stage_code),
             'overdue', n.status in ('open', 'action') and n.due_date < today,
             'mine', n.owner_id = auth.uid())
             order by case n.status when 'open' then 0 when 'action' then 1 when 'verify' then 2 else 3 end, n.due_date nulls last, n.created_at desc)
           from quality_ncrs n left join profiles o on o.id = n.owner_id left join projects p on p.id = n.project_id
          where (p_status = 'all' or (p_status = 'open' and n.status in ('open', 'action', 'verify')) or n.status = p_status)
            and (n.project_id is null or can_view_project(n.project_id) or can_plan() or n.raised_by = auth.uid() or n.owner_id = auth.uid())
          limit 300), '[]'::jsonb);
end;$$;

create or replace function set_quality_settings(p_data jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare d jsonb := '{}'::jsonb; k text; v jsonb; it jsonb;
begin
  if not is_admin() then raise exception 'Only the CEO changes the quality settings.'; end if;
  if p_data ? 'gate' then d := d || jsonb_build_object('gate', (p_data ->> 'gate')::boolean); end if;
  if p_data ? 'applies_from' then d := d || jsonb_build_object('applies_from', (p_data ->> 'applies_from')::date); end if;
  if p_data ? 'ncr_due_days' then
    if not ((p_data ->> 'ncr_due_days')::int between 1 and 30) then raise exception 'NCR due days: 1–30.'; end if;
    d := d || jsonb_build_object('ncr_due_days', (p_data ->> 'ncr_due_days')::int);
  end if;
  if p_data ? 'checklists' then
    for k, v in select * from jsonb_each(p_data -> 'checklists') loop
      if not exists (select 1 from project_stage_template() t where t.stage_code = k) then raise exception 'Unknown milestone %.', k; end if;
      if k = 'commissioning' then raise exception 'Commissioning has its own checklist.'; end if;
      if jsonb_typeof(v) <> 'array' then raise exception 'The checklist of % must be a list.', k; end if;
      for it in select * from jsonb_array_elements(v) loop
        if coalesce(length(btrim(it ->> 'key')), 0) = 0 or coalesce(length(btrim(it ->> 'label')), 0) < 5 then raise exception 'Every checklist item needs a key and a label.'; end if;
      end loop;
      if (select count(distinct x ->> 'key') <> count(*) from jsonb_array_elements(v) x) then raise exception 'Two items of % have the same key.', k; end if;
    end loop;
    d := d || jsonb_build_object('checklists', (select coalesce(jsonb_object_agg(k2, v2), '{}'::jsonb)
                                                   from jsonb_each((quality_cfg() -> 'checklists') || (p_data -> 'checklists')) e(k2, v2)
                                                  where jsonb_array_length(v2) > 0));
  end if;
  update business_settings set data = data || d, updated_by = auth.uid(), updated_at = now() where key = 'quality';
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'quality_settings', 'business_settings', 'quality', left(d::text, 300));
end;$$;

revoke all on function submit_inspection(uuid, text, jsonb, text[], text), raise_ncr(uuid, text, text, text, text, text, text, uuid),
  ncr_analyse(uuid, text[], text, text, text, text, text, uuid, date), ncr_action_done(uuid, text, numeric), ncr_verify(uuid, boolean, text),
  ncr_cancel(uuid, text), project_quality(uuid), quality_dashboard(date, date), ncr_list(text), set_quality_settings(jsonb) from public, anon;
grant execute on function submit_inspection(uuid, text, jsonb, text[], text), raise_ncr(uuid, text, text, text, text, text, text, uuid),
  ncr_analyse(uuid, text[], text, text, text, text, text, uuid, date), ncr_action_done(uuid, text, numeric), ncr_verify(uuid, boolean, text),
  ncr_cancel(uuid, text), project_quality(uuid), quality_dashboard(date, date), ncr_list(text), set_quality_settings(jsonb) to authenticated;
grant execute on function sigma_level(numeric) to authenticated;

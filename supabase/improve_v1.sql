-- Continuous improvement: Kaizen + RACI + Theory of Constraints (GIOMS · phase 4) (20 Dec 2026)
--
-- Kaizen (PDCA)
--   · Anyone submits an improvement idea: the problem today, the idea, area, benefit, estimated saving (₹ a month,
--     before GST) and effort. Staff vote for ideas (not their own).
--   · A planner reviews it: PLAN (owner, due date, plan) · rejected (with a reason, so the person learns why) ·
--     parked (good, later).
--   · DO (owner: what was tried) → CHECK (did it work? actual saving) → ACT: a planner makes it the standard
--     (how: checklist, SOP, training) and it is done; if it did not work it goes back to PLAN for another cycle.
--   · Ideas can be raised against a quality NCR or a bottleneck (Theory of Constraints focusing step).
-- RACI
--   · One table: business processes × positions. R = does the work, A = answers for it (exactly one per
--     process), C = asked before, I = told after. The CEO edits the processes, positions and letters; each
--     position lists the staff whose designation (or allocation level) matches it. Everyone sees the table and
--     "my responsibilities". Problems (no A, two A's, nobody R) are flagged.
-- Theory of Constraints (bottleneck finder)
--   · toc_flow(days): for every stage of the sales funnel, job delivery and subsidy: work in progress (WIP), how
--     long it has waited, how many left the stage in the period (throughput) and arrived, the queue in days
--     (Little's law: WIP ÷ daily throughput), money waiting, open constraints and NCRs, and the oldest items.
--   · The constraint is the stage where work has waited the most days in total; the screen walks through the
--     five focusing steps (identify, exploit, subordinate, elevate, repeat) and links Kaizen ideas to it.
-- Needs pipeline_forecast_v1.sql, planning_v1.sql and quality_v1.sql. Safe to run more than once.

-- ═══ Kaizen ═══
create sequence if not exists kaizen_seq;
create table if not exists kaizen_ideas (
  id              uuid primary key default gen_random_uuid(),
  kz_number       text unique not null default 'KZ-' || lpad(nextval('kaizen_seq')::text, 4, '0'),
  title           text not null check (char_length(title) between 5 and 120),
  problem         text not null check (char_length(problem) between 10 and 1000),
  proposal        text not null check (char_length(proposal) between 10 and 1000),
  area            text not null check (area in ('sales', 'project', 'store', 'quality', 'service', 'office', 'safety', 'other')),
  benefit         text not null check (benefit in ('time', 'cost', 'quality', 'safety', 'customer', 'other')),
  est_saving      numeric(12,2) not null default 0 check (est_saving >= 0),
  effort          text not null default 'low' check (effort in ('low', 'medium', 'high')),
  toc_ref         text,                    -- 'delivery:material_procurement' etc.
  focus_step      text check (focus_step in ('exploit', 'subordinate', 'elevate')),
  ncr_id          uuid references quality_ncrs(id) on delete set null,
  status          text not null default 'submitted' check (status in ('submitted', 'plan', 'do', 'check', 'done', 'rejected', 'parked')),
  cycle           int not null default 1,
  owner_id        uuid references profiles(id) on delete set null,
  due_date        date,
  plan_note       text,
  do_note         text,
  check_note      text,
  effective       boolean,
  actual_saving   numeric(12,2) check (actual_saving >= 0),
  standard_note   text,
  decision_note   text,
  decided_by_name text,
  decided_at      timestamptz,
  raised_by       uuid references profiles(id) on delete set null,
  raised_by_name  text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  done_at         timestamptz
);
create index if not exists kaizen_ideas_status on kaizen_ideas (status, created_at desc);
alter table kaizen_ideas enable row level security;
drop policy if exists "kaizen_ideas_read" on kaizen_ideas;
create policy "kaizen_ideas_read" on kaizen_ideas for select using (is_staff());
revoke insert, update, delete on kaizen_ideas from anon, authenticated;

create table if not exists kaizen_votes (
  idea_id    uuid not null references kaizen_ideas(id) on delete cascade,
  user_id    uuid not null references profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (idea_id, user_id)
);
alter table kaizen_votes enable row level security;
drop policy if exists "kaizen_votes_read" on kaizen_votes;
create policy "kaizen_votes_read" on kaizen_votes for select using (is_staff());
revoke insert, update, delete on kaizen_votes from anon, authenticated;

create or replace function submit_kaizen(p_title text, p_problem text, p_proposal text, p_area text, p_benefit text,
                                         p_saving numeric, p_effort text, p_toc_ref text, p_focus text, p_ncr uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  if coalesce(length(btrim(p_title)), 0) < 5 then raise exception 'Give the idea a short title.'; end if;
  if coalesce(length(btrim(p_problem)), 0) < 10 then raise exception 'Describe the problem as it is today.'; end if;
  if coalesce(length(btrim(p_proposal)), 0) < 10 then raise exception 'Describe your idea.'; end if;
  if p_area not in ('sales', 'project', 'store', 'quality', 'service', 'office', 'safety', 'other') then raise exception 'Choose the area.'; end if;
  if p_benefit not in ('time', 'cost', 'quality', 'safety', 'customer', 'other') then raise exception 'Choose the main benefit.'; end if;
  if coalesce(p_effort, 'low') not in ('low', 'medium', 'high') then raise exception 'Choose the effort.'; end if;
  if coalesce(p_saving, 0) < 0 then raise exception 'The saving cannot be negative.'; end if;
  if p_focus is not null and p_focus not in ('exploit', 'subordinate', 'elevate') then raise exception 'Unknown focusing step.'; end if;
  if p_ncr is not null and not exists (select 1 from quality_ncrs where id = p_ncr) then raise exception 'NCR not found.'; end if;
  insert into kaizen_ideas (title, problem, proposal, area, benefit, est_saving, effort, toc_ref, focus_step, ncr_id, raised_by, raised_by_name)
    values (left(btrim(p_title), 120), left(btrim(p_problem), 1000), left(btrim(p_proposal), 1000), p_area, p_benefit,
            round(coalesce(p_saving, 0), 2), coalesce(p_effort, 'low'), nullif(left(btrim(coalesce(p_toc_ref, '')), 60), ''), p_focus, p_ncr,
            auth.uid(), my_name())
    returning id into v_id;
  insert into notifications (user_id, type, title, message, link)
    select id, 'kaizen', 'New improvement idea', left(btrim(p_title), 180), '/staff/improve?tab=kaizen&idea=' || v_id
      from profiles where status = 'active' and role in ('admin', 'task_manager') and id is distinct from auth.uid();
  return v_id;
end;$$;

create or replace function vote_kaizen(p_id uuid)
returns int language plpgsql security definer set search_path = public as $$
declare k kaizen_ideas; n int;
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  select * into k from kaizen_ideas where id = p_id;
  if not found then raise exception 'Idea not found.'; end if;
  if coalesce(k.raised_by = auth.uid(), false) then raise exception 'You cannot vote for your own idea.'; end if;
  if exists (select 1 from kaizen_votes where idea_id = p_id and user_id = auth.uid()) then
    delete from kaizen_votes where idea_id = p_id and user_id = auth.uid();
  else
    if k.status in ('done', 'rejected') then raise exception 'Voting is closed on this idea.'; end if;
    insert into kaizen_votes (idea_id, user_id) values (p_id, auth.uid());
  end if;
  select count(*) into n from kaizen_votes where idea_id = p_id;
  return n;
end;$$;

-- A planner decides: plan (owner, due date, plan) · rejected (reason) · parked
create or replace function review_kaizen(p_id uuid, p_decision text, p_owner uuid, p_due date, p_plan text, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare k kaizen_ideas;
begin
  if not can_plan() then raise exception 'Ideas are reviewed by the CEO, managers and planners.'; end if;
  select * into k from kaizen_ideas where id = p_id for update;
  if not found then raise exception 'Idea not found.'; end if;
  if k.status not in ('submitted', 'parked') then raise exception 'This idea has already been decided (%).', k.status; end if;
  if p_decision = 'plan' then
    if not exists (select 1 from profiles where id = p_owner and status = 'active') then raise exception 'Choose who will carry it out.'; end if;
    if p_due is null or p_due < ist_today() then raise exception 'Choose a due date (today or later).'; end if;
    if coalesce(length(btrim(p_plan)), 0) < 10 then raise exception 'Write the plan: what will be tried, and how you will know it worked.'; end if;
    update kaizen_ideas set status = 'plan', owner_id = p_owner, due_date = p_due, plan_note = left(btrim(p_plan), 1000),
           decision_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), decided_by_name = my_name(), decided_at = now(), updated_at = now()
     where id = p_id;
    insert into notifications (user_id, type, title, message, link)
      select u, 'kaizen', k.kz_number || ': ' || case when u = p_owner then 'improvement for you to carry out, due ' || to_char(p_due, 'DD Mon') else 'your idea was approved' end,
             k.title, '/staff/improve?tab=kaizen&idea=' || p_id
        from (select p_owner u union select k.raised_by) x where u is not null and u is distinct from auth.uid();
  elsif p_decision in ('rejected', 'parked') then
    if p_decision = 'rejected' and coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say why, so the person learns from it.'; end if;
    update kaizen_ideas set status = p_decision, decision_note = nullif(left(btrim(coalesce(p_note, '')), 500), ''),
           decided_by_name = my_name(), decided_at = now(), updated_at = now() where id = p_id;
    if k.raised_by is distinct from auth.uid() and k.raised_by is not null then
      insert into notifications (user_id, type, title, message, link)
        values (k.raised_by, 'kaizen', k.kz_number || ': your idea was ' || case when p_decision = 'parked' then 'kept for later' else 'not taken up' end,
                coalesce(nullif(btrim(coalesce(p_note, '')), ''), k.title), '/staff/improve?tab=kaizen&idea=' || p_id);
    end if;
  else
    raise exception 'Unknown decision.';
  end if;
end;$$;

-- DO → CHECK → ACT
create or replace function kaizen_step(p_id uuid, p_step text, p_note text, p_effective boolean, p_saving numeric)
returns void language plpgsql security definer set search_path = public as $$
declare k kaizen_ideas;
begin
  select * into k from kaizen_ideas where id = p_id for update;
  if not found then raise exception 'Idea not found.'; end if;
  if not (can_plan() or coalesce(k.owner_id = auth.uid(), false)) then raise exception 'The idea''s owner or a planner moves it on.'; end if;
  if p_step = 'do' then
    if k.status <> 'plan' then raise exception 'Plan it first.'; end if;
    if coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say what is being tried.'; end if;
    update kaizen_ideas set status = 'do', do_note = left(btrim(p_note), 1000), updated_at = now() where id = p_id;
  elsif p_step = 'check' then
    if k.status <> 'do' then raise exception 'Try it first (Do).'; end if;
    if p_effective is null then raise exception 'Did it work?'; end if;
    if coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Write what the result was (measure it if you can).'; end if;
    if coalesce(p_saving, 0) < 0 then raise exception 'The saving cannot be negative.'; end if;
    update kaizen_ideas set status = 'check', check_note = left(btrim(p_note), 1000), effective = p_effective,
           actual_saving = case when p_effective then round(coalesce(p_saving, 0), 2) else 0 end, updated_at = now() where id = p_id;
  elsif p_step = 'act' then
    if k.status <> 'check' then raise exception 'Check the result first.'; end if;
    if not can_plan() then raise exception 'A planner makes it the standard (or sends it back).'; end if;
    if coalesce(length(btrim(p_note)), 0) < 5 then
      raise exception '%', case when k.effective then 'Say how it becomes the standard (checklist, SOP, training, kit list …).' else 'Say what to change in the next try.' end;
    end if;
    if k.effective then
      update kaizen_ideas set status = 'done', standard_note = left(btrim(p_note), 1000), done_at = now(), updated_at = now() where id = p_id;
      insert into notifications (user_id, type, title, message, link)
        select u, 'kaizen', k.kz_number || ': improvement is now the standard. Thank you!', k.title, '/staff/improve?tab=kaizen&idea=' || p_id
          from (select k.raised_by u union select k.owner_id) x where u is not null and u is distinct from auth.uid();
    else
      update kaizen_ideas set status = 'plan', cycle = cycle + 1,
             plan_note = left(btrim(p_note) || E'\n— earlier plan: ' || coalesce(plan_note, ''), 1000),
             do_note = null, check_note = null, effective = null, actual_saving = null, updated_at = now() where id = p_id;
    end if;
  else
    raise exception 'Unknown step.';
  end if;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'kaizen_' || p_step, 'kaizen_ideas', p_id::text, k.kz_number || ' ' || p_step);
end;$$;

create or replace function kaizen_list(p_status text default 'active')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare today date := ist_today();
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  return coalesce((select jsonb_agg(to_jsonb(k) || jsonb_build_object(
             'owner_name', (select full_name from profiles where id = k.owner_id),
             'votes', (select count(*) from kaizen_votes v where v.idea_id = k.id),
             'my_vote', exists (select 1 from kaizen_votes v where v.idea_id = k.id and v.user_id = auth.uid()),
             'mine', coalesce(k.raised_by = auth.uid(), false) or coalesce(k.owner_id = auth.uid(), false),
             'ncr_number', (select n.ncr_number from quality_ncrs n where n.id = k.ncr_id),
             'overdue', k.status in ('plan', 'do') and k.due_date < today)
           order by case k.status when 'submitted' then 0 when 'plan' then 1 when 'do' then 2 when 'check' then 3 when 'parked' then 4 else 5 end,
                    (select count(*) from kaizen_votes v where v.idea_id = k.id) desc, k.created_at desc)
         from kaizen_ideas k
        where case p_status when 'all' then true
                            when 'active' then k.status in ('submitted', 'plan', 'do', 'check')
                            when 'mine' then coalesce(k.raised_by = auth.uid(), false) or coalesce(k.owner_id = auth.uid(), false)
                            else k.status = p_status end), '[]'::jsonb);
end;$$;

create or replace function kaizen_stats(p_days int default 90)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f timestamptz := (ist_today() - greatest(coalesce(p_days, 90), 1))::timestamp at time zone 'Asia/Kolkata';
        staff int;
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  select count(*) into staff from profiles where status = 'active' and role <> 'admin';
  return jsonb_build_object(
    'days', p_days,
    'submitted', (select count(*) from kaizen_ideas where created_at >= f),
    'done', (select count(*) from kaizen_ideas where done_at >= f),
    'in_progress', (select count(*) from kaizen_ideas where status in ('plan', 'do', 'check')),
    'waiting_review', (select count(*) from kaizen_ideas where status = 'submitted'),
    'saving_month', (select coalesce(sum(actual_saving), 0) from kaizen_ideas where status = 'done'),
    'contributors', (select count(distinct raised_by) from kaizen_ideas where created_at >= f),
    'staff', staff,
    'participation_pct', case when staff > 0 then round(100.0 * (select count(distinct k.raised_by) from kaizen_ideas k join profiles p on p.id = k.raised_by
                                                                 where k.created_at >= f and p.role <> 'admin') / staff) end,
    'avg_days_to_decide', (select round(avg(extract(epoch from decided_at - created_at) / 86400)::numeric, 1) from kaizen_ideas where decided_at >= f),
    'by_area', coalesce((select jsonb_agg(jsonb_build_object('k', area, 'n', n) order by n desc)
                         from (select area, count(*) n from kaizen_ideas where created_at >= f group by area) x), '[]'),
    'top', coalesce((select jsonb_agg(jsonb_build_object('name', raised_by_name, 'ideas', n, 'done', d) order by d desc, n desc)
                     from (select raised_by_name, count(*) n, count(*) filter (where status = 'done') d from kaizen_ideas
                            where created_at >= f and raised_by_name is not null group by raised_by_name order by 3 desc, 2 desc limit 5) x), '[]'));
end;$$;

-- ═══ RACI ═══
insert into business_settings (key, data) values ('raci', jsonb_build_object('positions', jsonb_build_array(
  jsonb_build_object('key', 'ceo',      'label', 'CEO',                          'ceo', true),
  jsonb_build_object('key', 'bdm',      'label', 'Business Development Manager', 'level', 'bdm',     'match', 'business\s*dev.*manager'),
  jsonb_build_object('key', 'sales',    'label', 'Sales team',                   'match', 'sales|\mbde\M|marketing|tele\s*-?\s*call|customer\s*relation'),
  jsonb_build_object('key', 'pm',       'label', 'Project Manager',              'level', 'project', 'match', 'project\s*manager'),
  jsonb_build_object('key', 'design',   'label', 'Design engineer',              'match', 'design'),
  jsonb_build_object('key', 'site',     'label', 'Site engineer / supervisor',   'match', 'site\s*(engineer|supervisor)|supervisor'),
  jsonb_build_object('key', 'crew',     'label', 'Technicians & crew',           'match', 'technician|helper|electrician|wire\s*man|installer|fitter|welder|plumber'),
  jsonb_build_object('key', 'store',    'label', 'Store & purchase',             'match', 'store|purchase|procure'),
  jsonb_build_object('key', 'accounts', 'label', 'Accounts',                     'match', 'account'),
  jsonb_build_object('key', 'office',   'label', 'Office / admin officer',       'match', 'office|admin|reception|front\s*desk'))))
on conflict (key) do nothing;

create table if not exists raci_processes (
  id          uuid primary key default gen_random_uuid(),
  code        text unique not null,
  name        text not null check (char_length(name) between 3 and 120),
  area        text not null default 'other',
  note        text,
  sort_order  int not null default 100,
  active      boolean not null default true,
  updated_at  timestamptz not null default now()
);
create table if not exists raci_cells (
  process_id   uuid not null references raci_processes(id) on delete cascade,
  position_key text not null,
  letter       text not null check (letter in ('R', 'A', 'C', 'I')),
  updated_by_name text,
  updated_at   timestamptz not null default now(),
  primary key (process_id, position_key)
);
alter table raci_processes enable row level security;
alter table raci_cells enable row level security;
drop policy if exists "raci_processes_read" on raci_processes;
create policy "raci_processes_read" on raci_processes for select using (is_staff());
drop policy if exists "raci_cells_read" on raci_cells;
create policy "raci_cells_read" on raci_cells for select using (is_staff());
revoke insert, update, delete on raci_processes, raci_cells from anon, authenticated;

-- Default processes and letters (the CEO edits them); seeded only once per process code
with p(code, name, area, sort_order, cells) as (values
  ('lead',        'Lead capture & follow-up',              'sales',    10, '{"sales":"R","bdm":"A","office":"C","ceo":"I"}'),
  ('site_visit',  'Site visit & survey',                   'sales',    20, '{"design":"R","bdm":"A","sales":"C","site":"C"}'),
  ('quotation',   'Quotation & costing',                   'sales',    30, '{"design":"R","bdm":"A","store":"C","ceo":"I"}'),
  ('price_ok',    'Price & margin approval',               'sales',    40, '{"ceo":"A","bdm":"R","design":"C"}'),
  ('order',       'Order confirmation & advance',          'sales',    50, '{"sales":"R","bdm":"A","accounts":"C","ceo":"I"}'),
  ('job_card',    'Job card & project plan',               'project',  60, '{"office":"R","pm":"A","site":"C","ceo":"I"}'),
  ('purchase',    'Material purchase',                     'store',    70, '{"store":"R","pm":"A","accounts":"C","design":"C"}'),
  ('store_issue', 'Store issue & dispatch to site',        'store',    80, '{"store":"R","pm":"A","site":"I"}'),
  ('install',     'Installation work',                     'project',  90, '{"crew":"R","site":"R","pm":"A","design":"C"}'),
  ('inspection',  'Quality inspection & NCRs',             'quality', 100, '{"site":"R","pm":"A","crew":"I","ceo":"I"}'),
  ('liaison',     'Net meter, DISCOM & subsidy liaison',   'project', 110, '{"office":"R","pm":"A","ceo":"I"}'),
  ('commission',  'Commissioning & handover',              'project', 120, '{"site":"R","pm":"A","crew":"C","sales":"I","ceo":"I"}'),
  ('invoice',     'Invoicing & collection',                'office',  130, '{"accounts":"R","ceo":"A","pm":"C","sales":"C"}'),
  ('service',     'Service & AMC tickets',                 'service', 140, '{"site":"R","crew":"R","pm":"A","office":"C"}'),
  ('hr',          'Attendance & leave approval',           'office',  150, '{"office":"R","ceo":"A"}'),
  ('kaizen',      'Improvement ideas review',              'other',   160, '{"pm":"R","ceo":"A","bdm":"C"}')
), ins as (
  insert into raci_processes (code, name, area, sort_order)
    select code, name, area, sort_order from p
    on conflict (code) do nothing
    returning id, code
)
insert into raci_cells (process_id, position_key, letter)
  select ins.id, c.key, c.value from ins join p using (code) cross join lateral jsonb_each_text(p.cells::jsonb) c
on conflict do nothing;

-- Staff who hold a position
create or replace function raci_holders(pos jsonb)
returns table (id uuid, full_name text) language sql stable security definer set search_path = public as $$
  select p.id, p.full_name from profiles p
   where p.status = 'active'
     and ((coalesce((pos ->> 'ceo')::boolean, false) and p.role = 'admin' and not coalesce(p.super_admin, false))
       or (pos ->> 'level' is not null and p.allocation_level = pos ->> 'level')
       or (coalesce(pos ->> 'match', '') <> '' and p.role <> 'admin' and coalesce(p.designation, '') ~* (pos ->> 'match')))
   order by p.full_name;
$$;
revoke all on function raci_holders(jsonb) from public, anon, authenticated;

create or replace function raci_matrix()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare pos jsonb := coalesce((select data -> 'positions' from business_settings where key = 'raci'), '[]'::jsonb);
        mykeys text[];
begin
  if not is_staff() then raise exception 'Sign in first.'; end if;
  select coalesce(array_agg(x ->> 'key'), '{}') into mykeys from jsonb_array_elements(pos) x
   where exists (select 1 from raci_holders(x) h where h.id = auth.uid());
  return jsonb_build_object(
    'can_edit', is_admin(),
    'positions', coalesce((select jsonb_agg(x || jsonb_build_object('holders',
                    coalesce((select jsonb_agg(h.full_name) from raci_holders(x) h), '[]'::jsonb)) order by o)
                  from jsonb_array_elements(pos) with ordinality t(x, o)), '[]'::jsonb),
    'my_positions', to_jsonb(mykeys),
    'processes', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'code', r.code, 'name', r.name, 'area', r.area, 'note', r.note,
                    'sort_order', r.sort_order, 'active', r.active,
                    'cells', coalesce((select jsonb_object_agg(c.position_key, c.letter) from raci_cells c where c.process_id = r.id), '{}'::jsonb),
                    'issues', to_jsonb(array_remove(array[
                       case when (select count(*) from raci_cells c where c.process_id = r.id and c.letter = 'A') = 0 then 'no_a' end,
                       case when (select count(*) from raci_cells c where c.process_id = r.id and c.letter = 'A') > 1 then 'many_a' end,
                       case when (select count(*) from raci_cells c where c.process_id = r.id and c.letter = 'R') = 0 then 'no_r' end,
                       case when exists (select 1 from raci_cells c where c.process_id = r.id
                                          and not exists (select 1 from jsonb_array_elements(pos) x where x ->> 'key' = c.position_key)) then 'old_position' end], null)),
                    'mine', coalesce((select jsonb_agg(c.letter order by c.letter) from raci_cells c where c.process_id = r.id and c.position_key = any (mykeys)), '[]'::jsonb))
                  order by r.sort_order, r.name)
                  from raci_processes r where r.active or is_admin()), '[]'::jsonb));
end;$$;

create or replace function set_raci_cell(p_process uuid, p_position text, p_letter text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO changes the RACI table.'; end if;
  if not exists (select 1 from raci_processes where id = p_process) then raise exception 'Process not found.'; end if;
  if nullif(p_letter, '') is null then
    delete from raci_cells where process_id = p_process and position_key = p_position;
    return;
  end if;
  if p_letter not in ('R', 'A', 'C', 'I') then raise exception 'Use R, A, C or I.'; end if;
  if not exists (select 1 from business_settings, jsonb_array_elements(data -> 'positions') x where key = 'raci' and x ->> 'key' = p_position) then
    raise exception 'Unknown position.';
  end if;
  insert into raci_cells (process_id, position_key, letter, updated_by_name) values (p_process, p_position, p_letter, my_name())
    on conflict (process_id, position_key) do update set letter = excluded.letter, updated_by_name = excluded.updated_by_name, updated_at = now();
end;$$;

create or replace function save_raci_process(p_id uuid, p_name text, p_area text, p_note text, p_active boolean, p_sort int)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid := p_id;
begin
  if not is_admin() then raise exception 'Only the CEO changes the RACI table.'; end if;
  if coalesce(length(btrim(p_name)), 0) < 3 then raise exception 'Name the process.'; end if;
  if v_id is null then
    insert into raci_processes (code, name, area, note, sort_order)
      values ('p_' || substr(md5(random()::text), 1, 8), left(btrim(p_name), 120), coalesce(nullif(p_area, ''), 'other'),
              nullif(left(btrim(coalesce(p_note, '')), 300), ''), coalesce(p_sort, (select coalesce(max(sort_order), 0) + 10 from raci_processes)))
      returning id into v_id;
  else
    update raci_processes set name = left(btrim(p_name), 120), area = coalesce(nullif(p_area, ''), area),
           note = nullif(left(btrim(coalesce(p_note, '')), 300), ''), active = coalesce(p_active, active),
           sort_order = coalesce(p_sort, sort_order), updated_at = now() where id = v_id;
    if not found then raise exception 'Process not found.'; end if;
  end if;
  return v_id;
end;$$;

create or replace function set_raci_positions(p_positions jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare x jsonb; keys text[] := '{}'; res jsonb := '[]'::jsonb;
begin
  if not is_admin() then raise exception 'Only the CEO changes the RACI positions.'; end if;
  if jsonb_typeof(p_positions) <> 'array' or jsonb_array_length(p_positions) = 0 then raise exception 'Keep at least one position.'; end if;
  if jsonb_array_length(p_positions) > 20 then raise exception 'At most 20 positions.'; end if;
  for x in select * from jsonb_array_elements(p_positions) loop
    if coalesce(x ->> 'key', '') !~ '^[a-z][a-z0-9_]{1,20}$' then raise exception 'Bad position key.'; end if;
    if x ->> 'key' = any (keys) then raise exception 'Two positions have the same key.'; end if;
    if coalesce(length(btrim(x ->> 'label')), 0) < 2 then raise exception 'Name every position.'; end if;
    if x ->> 'level' is not null and x ->> 'level' not in ('senior', 'junior', 'project', 'bdm') then raise exception 'Unknown allocation level.'; end if;
    begin perform '' ~* coalesce(x ->> 'match', ''); exception when others then
      raise exception 'The designation words for "%" are not valid. Separate words with |', x ->> 'label'; end;
    keys := keys || (x ->> 'key');
    res := res || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('key', x ->> 'key', 'label', left(btrim(x ->> 'label'), 60),
             'match', nullif(left(btrim(coalesce(x ->> 'match', '')), 200), ''), 'level', x ->> 'level',
             'ceo', case when coalesce((x ->> 'ceo')::boolean, false) then true end)));
  end loop;
  update business_settings set data = jsonb_build_object('positions', res), updated_by = auth.uid(), updated_at = now() where key = 'raci';
end;$$;

-- ═══ Theory of Constraints: where does work wait? ═══
create or replace function toc_flow(p_days int default 30)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare d int := least(greatest(coalesce(p_days, 30), 7), 365);
        today date := ist_today();
        f timestamptz := (ist_today() - least(greatest(coalesce(p_days, 30), 7), 365))::timestamp at time zone 'Asia/Kolkata';
        gstk numeric := 1 + coalesce((select (data ->> 'gst_effective_pct')::numeric from business_settings where key = 'job_costing'), 8.9) / 100;
        sales_ok boolean := pipeline_access();
        stages jsonb; v jsonb;
begin
  if not (can_plan() or sales_ok) then raise exception 'For the CEO, managers, planners and the Business Development Manager.'; end if;

  with
  -- Sales funnel (pipeline_forecast_v1.sql stages)
  s_order(code, name, ord) as (values ('enquiry', 'Enquiry', 1), ('site_visit', 'Site visit booked', 2), ('visited', 'Visited / technical review', 3),
                                       ('preparing', 'Quotation being prepared', 4), ('ceo', 'Waiting for CEO approval', 5),
                                       ('with_customer', 'With the customer', 6), ('accepted', 'Accepted, advance pending', 7)),
  deals as (
    select q.id, q.quotation_number ref, q.customer_name who, pipeline_stage(q.status) stage, deal_value(q) val,
           coalesce((select max(h.created_at) from quotation_status_history h where h.quotation_id = q.id and h.to_status = q.status), q.created_at) since
      from quotation_requests q where sales_ok and pipeline_stage(q.status) not in ('won', 'lost')),
  s_moves as (
    select pipeline_stage(coalesce(h.from_status, '')) fs, pipeline_stage(h.to_status) ts from quotation_status_history h
     where sales_ok and h.created_at >= f),
  sales as (
    select 'sales'::text lane, o.code, o.name, o.ord,
           count(x.id) wip, 0 blocked,
           coalesce(sum(today - (x.since at time zone 'Asia/Kolkata')::date), 0) total_days,
           round(avg(today - (x.since at time zone 'Asia/Kolkata')::date)::numeric, 1) avg_age,
           max(today - (x.since at time zone 'Asia/Kolkata')::date) max_age,
           coalesce(sum(x.val), 0) value,
           (select count(*) from s_moves m where m.fs = o.code and m.ts <> o.code) done,
           case when o.code = 'enquiry' then (select count(*) from quotation_requests q where sales_ok and q.created_at >= f)
                else (select count(*) from s_moves m where m.ts = o.code and m.fs <> o.code) end arrived,
           0 constraints, 0 ncrs,
           coalesce((select jsonb_agg(jsonb_build_object('id', y.id, 'ref', y.ref, 'who', y.who, 'age', today - (y.since at time zone 'Asia/Kolkata')::date, 'kind', 'quote') order by y.since)
                     from (select * from deals z where z.stage = o.code order by z.since limit 6) y), '[]') items
      from s_order o left join deals x on x.stage = o.code
     group by o.code, o.name, o.ord),
  -- Job delivery: each live job sits at its first unfinished main milestone
  psh as (
    select s.*, p.status pstatus, p.job_number, p.customer_name, p.order_value, p.start_date, p.created_at pcreated, coalesce(p.subsidy_job, false) subsidy_job
      from project_stage_history s join projects p on p.id = s.project_id
     where coalesce(s.phase, '') not in ('Service life', 'End of life')),
  d_order as (
    select stage_code code, min(stage_name) name, min(sort_order) ord, bool_or(coalesce(is_subsidy, false)) sub
      from psh group by stage_code),
  cur as (
    select distinct on (s.project_id, coalesce(s.is_subsidy, false))
           s.project_id, s.stage_code, s.status, s.sort_order, coalesce(s.is_subsidy, false) sub, s.job_number, s.customer_name, s.order_value,
           coalesce((select max(coalesce(e.completed_at, e.actual_date::timestamp at time zone 'Asia/Kolkata')) from psh e
                      where e.project_id = s.project_id and e.sort_order < s.sort_order and e.status = 'completed'
                        and (coalesce(e.is_subsidy, false) = coalesce(s.is_subsidy, false) or e.stage_code = 'commissioning')),
                    s.start_date::timestamp at time zone 'Asia/Kolkata', s.pcreated) since
      from psh s
     where s.status not in ('completed', 'skipped')
       and ((not coalesce(s.is_subsidy, false) and s.pstatus in ('planning', 'in_progress'))
         or (coalesce(s.is_subsidy, false) and s.subsidy_job and s.pstatus <> 'cancelled'))
     order by s.project_id, coalesce(s.is_subsidy, false), s.sort_order),
  dmain as (select o.*, lag(o.code) over (partition by o.sub order by o.ord) prev_code from d_order o),
  delivery as (
    select case when o.sub then 'subsidy' else 'delivery' end lane, o.code, o.name, o.ord,
           count(c.project_id) wip, count(c.project_id) filter (where c.status = 'blocked') blocked,
           coalesce(sum(greatest(today - (c.since at time zone 'Asia/Kolkata')::date, 0)), 0) total_days,
           round(avg(greatest(today - (c.since at time zone 'Asia/Kolkata')::date, 0))::numeric, 1) avg_age,
           max(greatest(today - (c.since at time zone 'Asia/Kolkata')::date, 0)) max_age,
           coalesce(round(sum(c.order_value / gstk), 2), 0) value,
           (select count(*) from psh e where e.stage_code = o.code and e.status = 'completed'
               and coalesce(e.completed_at, e.actual_date::timestamp at time zone 'Asia/Kolkata') >= f) done,
           case when o.prev_code is null then (select count(*) from projects p where p.created_at >= f and p.status <> 'cancelled')
                else (select count(*) from psh e where e.stage_code = o.prev_code and e.status = 'completed'
                         and coalesce(e.completed_at, e.actual_date::timestamp at time zone 'Asia/Kolkata') >= f) end arrived,
           (select count(*) from lps_constraints k join cur c2 on c2.project_id = k.project_id and c2.stage_code = k.stage_code
             where k.status = 'open' and k.stage_code = o.code) constraints,
           (select count(*) from quality_ncrs n join cur c2 on c2.project_id = n.project_id and c2.stage_code = n.stage_code
             where n.status in ('open', 'action', 'verify') and n.stage_code = o.code) ncrs,
           coalesce((select jsonb_agg(jsonb_build_object('id', y.project_id, 'ref', y.job_number, 'who', y.customer_name,
                        'age', greatest(today - (y.since at time zone 'Asia/Kolkata')::date, 0), 'blocked', y.status = 'blocked', 'kind', 'job') order by y.since)
                     from (select * from cur z where z.stage_code = o.code order by z.since limit 6) y), '[]') items
      from dmain o left join cur c on c.stage_code = o.code
     where can_plan()
     group by o.code, o.name, o.ord, o.sub, o.prev_code),
  allst as (select * from sales where sales_ok union all select * from delivery)
  select coalesce(jsonb_agg(jsonb_build_object('lane', lane, 'code', code, 'name', name, 'ord', ord, 'wip', wip, 'blocked', blocked,
           'total_days', total_days, 'avg_age', avg_age, 'max_age', max_age, 'value', value, 'done', done, 'arrived', arrived,
           'per_week', round(done * 7.0 / d, 1),
           'queue_days', case when done > 0 then round(wip * d::numeric / done, 1) end,
           'growing', arrived > done, 'constraints', constraints, 'ncrs', ncrs, 'items', items) order by lane, ord), '[]'::jsonb)
    into stages from allst;

  select jsonb_build_object(
    'days', d, 'from', (f at time zone 'Asia/Kolkata')::date, 'to', today, 'sales_visible', sales_ok, 'delivery_visible', can_plan(),
    'stages', stages,
    -- the constraint of each lane, and of the whole business (sales + delivery): most days waited in total
    'constraint', (select s from jsonb_array_elements(stages) s where s ->> 'lane' in ('sales', 'delivery') and (s ->> 'wip')::int > 0
                    order by (s ->> 'total_days')::numeric desc, (s ->> 'wip')::int desc limit 1),
    'lane_constraint', coalesce((select jsonb_object_agg(lane, code) from (
                         select distinct on (s ->> 'lane') s ->> 'lane' lane, s ->> 'code' code from jsonb_array_elements(stages) s
                          where (s ->> 'wip')::int > 0 order by s ->> 'lane', (s ->> 'total_days')::numeric desc) x), '{}'::jsonb),
    'throughput', jsonb_build_object(
       'won', case when sales_ok then (select count(*) from quotation_requests q where q.converted_at >= f) end,
       'commissioned', (select count(*) from project_stage_history e where e.stage_code = 'commissioning' and e.status = 'completed'
                          and coalesce(e.completed_at, e.actual_date::timestamp at time zone 'Asia/Kolkata') >= f),
       'live_jobs', (select count(*) from projects where status in ('planning', 'in_progress')),
       'on_hold', (select count(*) from projects where status = 'on_hold')),
    'kaizen', coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'kz_number', k.kz_number, 'title', k.title, 'status', k.status,
                         'focus_step', k.focus_step, 'toc_ref', k.toc_ref) order by k.created_at desc)
                        from kaizen_ideas k where k.toc_ref is not null and k.status not in ('rejected')), '[]'::jsonb)
  ) into v;
  return v;
end;$$;

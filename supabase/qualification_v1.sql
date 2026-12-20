-- ═══════════════════════════════════════════════════════════════
-- qualification_v1.sql — BANT and MEDDIC lead qualification on every quotation
--
--   * BANT (Budget, Authority, Need, Timeline) for homes and small jobs.
--     MEDDIC (Metrics, Economic buyer, Decision criteria, Decision process, Identify pain, Champion)
--     for commercial, industrial and institution jobs, and anything of 30 kW or more.
--     The CEO / admin manager can switch a quotation to the other checklist.
--   * qual_questions: the questions, answer choices and points (100 per checklist), one place for the
--     screen and the scoring. Score → grade: A 75+, B 50–74, C 25–49, D below 25. Some answers raise a red flag.
--   * save_qualification: anyone working on the quotation fills it in; the database scores it.
--     Every save is kept in quotation_qualification_log (cannot be edited or deleted).
--   * The answers and score change only through save_qualification (direct updates are refused).
--   * Gate: a quotation cannot go for CEO approval until its checklist is complete (every question answered).
--     Only enquiries logged from the day this runs; the CEO is never blocked and can turn the gate off.
--   * qualification_form(quotation): everything the quotation screen needs in one call.
--   * qualification_insights(from, to): coverage, win rate by grade and the weakest letters — to check
--     that grade A leads really do close more.
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists qual_questions (
  id          uuid primary key default gen_random_uuid(),
  framework   text not null check (framework in ('bant','meddic')),
  key         text not null,
  letter      text not null,
  letter_name text not null,
  sort        int  not null default 0,
  question    text not null,
  help        text,
  note_prompt text,
  options     jsonb not null,           -- [{v, label, pts, flag?}]
  required    boolean not null default true,
  active      boolean not null default true,
  unique (framework, key)
);
alter table qual_questions enable row level security;
drop policy if exists "qual_questions_read" on qual_questions;
create policy "qual_questions_read" on qual_questions for select using (is_staff());
revoke insert, update, delete on qual_questions from anon, authenticated;
grant select on qual_questions to authenticated;

alter table quotation_requests add column if not exists qual_framework  text;
alter table quotation_requests add column if not exists qual_answers    jsonb not null default '{}'::jsonb;
alter table quotation_requests add column if not exists qual_notes      jsonb not null default '{}'::jsonb;
alter table quotation_requests add column if not exists qual_next_step  text;
alter table quotation_requests add column if not exists qual_score      int;
alter table quotation_requests add column if not exists qual_grade      text;
alter table quotation_requests add column if not exists qual_complete   boolean not null default false;
alter table quotation_requests add column if not exists qual_flags      text[] not null default '{}';
alter table quotation_requests add column if not exists qual_updated_at timestamptz;
alter table quotation_requests add column if not exists qual_updated_by uuid references profiles(id) on delete set null;
alter table quotation_requests add column if not exists qualified_at    timestamptz;
do $$ begin
  alter table quotation_requests add constraint qr_qual_framework_chk check (qual_framework is null or qual_framework in ('bant','meddic'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table quotation_requests add constraint qr_qual_grade_chk check (qual_grade is null or qual_grade in ('A','B','C','D'));
exception when duplicate_object then null; end $$;
create index if not exists qr_qual_grade on quotation_requests (qual_grade);

create table if not exists quotation_qualification_log (
  id            uuid primary key default gen_random_uuid(),
  quotation_id  uuid not null references quotation_requests(id) on delete cascade,
  framework     text not null,
  answers       jsonb not null,
  notes         jsonb not null default '{}'::jsonb,
  next_step     text,
  score         int,
  grade         text,
  complete      boolean not null default false,
  saved_by      uuid references profiles(id) on delete set null,
  saved_by_name text,
  saved_at      timestamptz not null default now()
);
create index if not exists qql_quotation on quotation_qualification_log (quotation_id, saved_at desc);
alter table quotation_qualification_log enable row level security;
drop policy if exists "qql_read" on quotation_qualification_log;
create policy "qql_read" on quotation_qualification_log for select using (can_read_quotation(quotation_id));
revoke insert, update, delete on quotation_qualification_log from anon, authenticated;
grant select on quotation_qualification_log to authenticated;

-- The log is a record: no edits, no deletes (a quotation delete still removes its own rows)
create or replace function qql_append_only()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from quotation_requests where id = old.quotation_id) then return old; end if;
  raise exception 'The qualification history cannot be changed.';
end $$;
drop trigger if exists qql_append_only on quotation_qualification_log;
create trigger qql_append_only before update or delete on quotation_qualification_log
  for each row execute function qql_append_only();

-- ─── The questions ───────────────────────────────────────────────
insert into qual_questions (framework, key, letter, letter_name, sort, question, help, note_prompt, options, required) values
-- BANT
('bant','budget','B','Budget',10,'Has the customer agreed a budget for this system?',
 'Ask: "What amount did you have in mind?" Compare it with our price for the size they need.', 'Amount they mentioned',
 '[{"v":"fits","label":"Yes — it fits our price for the size they need","pts":15},
   {"v":"below","label":"Lower than our price — smaller system, EMI or subsidy needed","pts":8},
   {"v":"not_discussed","label":"Not discussed yet","pts":0},
   {"v":"none","label":"No budget — only checking prices","pts":0,"flag":"No budget"}]', true),
('bant','payment','B','Budget',20,'How will they pay?',
 'Own money, a bank / PM Surya Ghar solar loan, or still unsure.', null,
 '[{"v":"own","label":"Own funds","pts":10},
   {"v":"loan_ok","label":"Loan already sanctioned or clearly eligible","pts":10},
   {"v":"loan_needed","label":"Needs a solar loan — not applied yet","pts":6},
   {"v":"unknown","label":"Not known","pts":0}]', true),
('bant','decider','A','Authority',30,'Have we spoken to the person who decides?',
 'In many homes the decision is taken by a parent, spouse or a son / daughter abroad. Meet or call that person.', 'Who decides (relation / role)',
 '[{"v":"yes","label":"Yes — we spoke to the decision maker","pts":15},
   {"v":"known","label":"We know who decides, but have not met them","pts":7},
   {"v":"unknown","label":"Do not know who decides","pts":0,"flag":"Decision maker unknown"}]', true),
('bant','ownership','A','Authority',40,'Who owns the roof / premises?',
 'The EB connection and the roof must be in the owner''s name or have the owner''s consent (net meter, subsidy).', null,
 '[{"v":"owner","label":"The customer owns it","pts":10},
   {"v":"family","label":"Family-owned — the owner agrees","pts":7},
   {"v":"tenant","label":"Tenant — needs the landlord''s consent","pts":2,"flag":"Tenant — landlord consent needed"},
   {"v":"unknown","label":"Not known","pts":0}]', true),
('bant','pain','N','Need',50,'How strong is their need?',
 'High bills, power cuts, a new building, or a subsidy they want before it ends.', 'Their main reason, in their words',
 '[{"v":"high","label":"Strong — high bill or power cuts are a real problem","pts":15},
   {"v":"medium","label":"Interested in savings, but not urgent","pts":8},
   {"v":"low","label":"Just curious","pts":2},
   {"v":"unknown","label":"Not asked yet","pts":0}]', true),
('bant','site','N','Need',60,'Is the site ready for solar?',
 'Shadow-free roof area, sanctioned load enough for the system, single / three phase, EB name.', 'What needs fixing',
 '[{"v":"ready","label":"Ready — shadow-free roof, sanctioned load is enough","pts":10},
   {"v":"work","label":"Needs work first — load enhancement, roof repair, new meter","pts":5},
   {"v":"not_suitable","label":"Not suitable — shade, no roof space","pts":0,"flag":"Site not suitable"},
   {"v":"unknown","label":"Not checked yet","pts":0}]', true),
('bant','when','T','Timeline',70,'When do they want it running?', null, null,
 '[{"v":"d30","label":"Within 30 days","pts":15},
   {"v":"m3","label":"In 1–3 months","pts":10},
   {"v":"m6","label":"In 3–6 months","pts":4},
   {"v":"none","label":"No plan / some day","pts":0,"flag":"No timeline"}]', true),
('bant','trigger','T','Timeline',80,'Is something driving that date?',
 'Subsidy closing, summer bills, house-warming, construction finishing, a new EB connection.', 'What is driving it',
 '[{"v":"yes","label":"Yes — there is a reason to finish by a date","pts":10},
   {"v":"no","label":"No","pts":0}]', true),
-- MEDDIC
('meddic','metrics','M','Metrics',10,'Have we put numbers on their savings?',
 'Units and ₹ saved per year, payback years, diesel saved, demand charges cut. Shared and agreed with them.', '₹ saved per year · payback years',
 '[{"v":"agreed","label":"Savings and payback shared — and they agree with the numbers","pts":15},
   {"v":"shared","label":"Estimate shared, not yet agreed","pts":8},
   {"v":"none","label":"No numbers yet","pts":0}]', true),
('meddic','economic_buyer','E','Economic buyer',20,'Who signs the cheque / purchase order?',
 'The owner, MD, managing trustee or board — the person who can say yes to the money.', 'Name and designation',
 '[{"v":"met","label":"We met the person who signs, and they support it","pts":20},
   {"v":"identified","label":"Known by name, not met yet","pts":10},
   {"v":"unknown","label":"Not known","pts":0,"flag":"Economic buyer unknown"}]', true),
('meddic','criteria','DC','Decision criteria',30,'Do we know how they will choose?',
 'Price, panel / inverter brands, payback, warranty, DCR / ALMM, O&M, CAPEX or RESCO, finance.', 'Their criteria',
 '[{"v":"clear","label":"Clear — and our offer fits them","pts":15},
   {"v":"partly","label":"Partly known","pts":7},
   {"v":"unknown","label":"Not known","pts":0}]', true),
('meddic','process','DP','Decision process',40,'Do we know their buying steps and dates?',
 'Technical review, quotes compared, board / committee approval, PO, advance, DISCOM and CEIG approvals.', 'Steps and dates',
 '[{"v":"mapped","label":"Steps mapped with dates","pts":15},
   {"v":"partly","label":"Partly known","pts":7},
   {"v":"unknown","label":"Not known","pts":0}]', true),
('meddic','pain','I','Identify pain',50,'What problem does solar solve for them?',
 'High tariff, diesel generator cost, demand charges, power cuts stopping work, an ESG / green target.', 'The pain, with ₹ if known',
 '[{"v":"costed","label":"Clear pain with a ₹ cost, and they want it fixed","pts":15},
   {"v":"stated","label":"Pain mentioned, not costed","pts":7},
   {"v":"none","label":"No clear pain","pts":0,"flag":"No clear pain"}]', true),
('meddic','champion','C','Champion',60,'Do we have a champion inside?',
 'Someone in their organisation (manager, engineer, accountant) who wants this and pushes it for us.', 'Name and role',
 '[{"v":"strong","label":"Yes — someone inside is actively pushing for us","pts":20},
   {"v":"friendly","label":"A friendly contact, but not pushing","pts":10},
   {"v":"none","label":"No one","pts":0}]', true),
('meddic','competition','CO','Competition',70,'Who else are they talking to? (optional)',
 'Not scored. Helps the CEO price the deal.', 'Competitor names / prices',
 '[{"v":"only_us","label":"Only us","pts":0},
   {"v":"ahead","label":"Others — we are ahead","pts":0},
   {"v":"level","label":"Others — level","pts":0},
   {"v":"behind","label":"Others — we are behind","pts":0,"flag":"Behind a competitor"},
   {"v":"unknown","label":"Not known","pts":0}]', false)
on conflict (framework, key) do update set
  letter = excluded.letter, letter_name = excluded.letter_name, sort = excluded.sort, question = excluded.question,
  help = excluded.help, note_prompt = excluded.note_prompt, options = excluded.options, required = excluded.required;

-- Gate setting (applies to enquiries logged from today)
insert into business_settings (key, data)
values ('qualification', jsonb_build_object('gate', true, 'applies_from', ist_today()))
on conflict (key) do nothing;

-- ─── Scoring ─────────────────────────────────────────────────────
create or replace function qual_default_framework(p_consumer text, p_kw numeric)
returns text language sql immutable as $$
  select case when p_consumer in ('commercial','industrial','institution') or coalesce(p_kw, 0) >= 30 then 'meddic' else 'bant' end;
$$;

create or replace function qual_grade_for(p_score int)
returns text language sql immutable as $$
  select case when p_score is null then null when p_score >= 75 then 'A' when p_score >= 50 then 'B' when p_score >= 25 then 'C' else 'D' end;
$$;

create or replace function qual_evaluate(p_framework text, p_answers jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  r       record;
  v_ans   text;
  v_opt   jsonb;
  v_pts   int := 0;
  v_max   int := 0;
  v_qmax  int;
  v_got   int;
  v_miss  text[] := '{}';
  v_flags text[] := '{}';
  v_let   jsonb := '{}'::jsonb;
  v_score int;
  v_done  int := 0;
begin
  for r in select * from qual_questions where framework = p_framework and active order by sort loop
    v_ans := nullif(coalesce(p_answers, '{}'::jsonb) ->> r.key, '');
    select o into v_opt from jsonb_array_elements(r.options) o where o->>'v' = v_ans limit 1;
    select coalesce(max((o->>'pts')::int), 0) into v_qmax from jsonb_array_elements(r.options) o;
    v_got := case when v_opt is null then 0 else coalesce((v_opt->>'pts')::int, 0) end;
    if v_opt is null and r.required then v_miss := v_miss || r.question; end if;
    if v_opt is not null then v_done := v_done + 1; end if;
    if v_opt ? 'flag' then v_flags := v_flags || (v_opt->>'flag'); end if;
    v_pts := v_pts + v_got; v_max := v_max + v_qmax;
    v_let := jsonb_set(v_let, array[r.letter], jsonb_build_object(
      'name', r.letter_name,
      'score', coalesce((v_let->r.letter->>'score')::int, 0) + v_got,
      'max',   coalesce((v_let->r.letter->>'max')::int, 0) + v_qmax,
      'answered', coalesce((v_let->r.letter->>'answered')::int, 0) + (v_opt is not null)::int,
      'questions', coalesce((v_let->r.letter->>'questions')::int, 0) + 1));
  end loop;
  v_score := case when v_done = 0 then null when v_max = 0 then 0 else round(100.0 * v_pts / v_max)::int end;
  return jsonb_build_object('framework', p_framework, 'score', v_score, 'grade', qual_grade_for(v_score),
    'complete', v_done > 0 and cardinality(v_miss) = 0, 'missing', to_jsonb(v_miss), 'flags', to_jsonb(v_flags),
    'letters', v_let, 'answered', v_done);
end $$;

-- ─── Save ────────────────────────────────────────────────────────
create or replace function save_qualification(p_quotation uuid, p_answers jsonb, p_notes jsonb default '{}'::jsonb,
                                              p_next_step text default null, p_framework text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  q       quotation_requests%rowtype;
  v_fw    text;
  v_ans   jsonb := '{}'::jsonb;
  v_notes jsonb := '{}'::jsonb;
  r       record;
  v_val   text;
  v_txt   text;
  ev      jsonb;
  v_next  text := nullif(left(trim(coalesce(p_next_step, '')), 500), '');
begin
  if auth.uid() is null or not is_staff() then raise exception 'Sign in as staff.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  if not (can_view_quotation(p_quotation) or can_allocate()) then
    raise exception 'Only the people working on this quotation can fill in its checklist.';
  end if;
  if q.status = 'project_created' then raise exception 'This quotation has a job card — its checklist is locked.'; end if;
  if q.status in ('cancelled','rejected') then raise exception 'Reopen the quotation to change its checklist.'; end if;

  v_fw := coalesce(nullif(p_framework, ''), q.qual_framework,
                   qual_default_framework(q.consumer_type, coalesce(q.admin_capacity_kw, q.required_capacity_kw, q.recommended_capacity_kw)));
  if v_fw not in ('bant','meddic') then raise exception 'Choose BANT or MEDDIC.'; end if;
  if p_framework is not null and v_fw is distinct from coalesce(q.qual_framework,
       qual_default_framework(q.consumer_type, coalesce(q.admin_capacity_kw, q.required_capacity_kw, q.recommended_capacity_kw)))
     and not is_manager() then
    raise exception 'Only the CEO or admin manager can switch between BANT and MEDDIC.';
  end if;

  -- Keep only real questions and real choices
  for r in select * from qual_questions where framework = v_fw and active loop
    v_val := nullif(coalesce(p_answers, '{}'::jsonb) ->> r.key, '');
    if v_val is not null and exists (select 1 from jsonb_array_elements(r.options) o where o->>'v' = v_val) then
      v_ans := v_ans || jsonb_build_object(r.key, v_val);
    end if;
    v_txt := nullif(left(trim(coalesce(p_notes ->> r.key, '')), 500), '');
    if v_txt is not null then v_notes := v_notes || jsonb_build_object(r.key, v_txt); end if;
  end loop;

  ev := qual_evaluate(v_fw, v_ans);
  -- Only the checklist fields change here, so the per-role field checks are skipped (as for a customer rename)
  perform set_config('greenergy.qualifying', 'on', true);
  perform set_config('greenergy.converting', 'on', true);
  update quotation_requests set
    qual_framework  = v_fw,
    qual_answers    = v_ans,
    qual_notes      = v_notes,
    qual_next_step  = v_next,
    qual_score      = (ev->>'score')::int,
    qual_grade      = ev->>'grade',
    qual_complete   = (ev->>'complete')::boolean,
    qual_flags      = array(select jsonb_array_elements_text(ev->'flags')),
    qual_updated_at = now(),
    qual_updated_by = auth.uid(),
    qualified_at    = case when (ev->>'complete')::boolean then coalesce(qualified_at, now()) else null end
  where id = p_quotation;
  perform set_config('greenergy.qualifying', '', true);
  perform set_config('greenergy.converting', '', true);

  insert into quotation_qualification_log (quotation_id, framework, answers, notes, next_step, score, grade, complete, saved_by, saved_by_name)
  values (p_quotation, v_fw, v_ans, v_notes, v_next, (ev->>'score')::int, ev->>'grade', (ev->>'complete')::boolean, auth.uid(), my_name());

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'qualification', 'quotation_requests', p_quotation,
          coalesce(q.quotation_number, '') || ': ' || upper(v_fw) || ' ' || coalesce(ev->>'score', '–') || '/100'
          || coalesce(' grade ' || (ev->>'grade'), '') || case when (ev->>'complete')::boolean then ' (complete)' else '' end);
  return ev;
end $$;

-- ─── Gate: complete the checklist before CEO approval ────────────
create or replace function qual_gate()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  s  jsonb;
  ev jsonb;
  fw text;
begin
  if auth.uid() is null or coalesce(current_setting('greenergy.converting', true), '') = 'on' then return new; end if;
  -- The score is written only by save_qualification()
  if coalesce(current_setting('greenergy.qualifying', true), '') <> 'on' and (
       new.qual_framework is distinct from old.qual_framework or new.qual_answers is distinct from old.qual_answers
    or new.qual_notes is distinct from old.qual_notes or new.qual_next_step is distinct from old.qual_next_step
    or new.qual_score is distinct from old.qual_score or new.qual_grade is distinct from old.qual_grade
    or new.qual_complete is distinct from old.qual_complete or new.qual_flags is distinct from old.qual_flags
    or new.qual_updated_at is distinct from old.qual_updated_at or new.qual_updated_by is distinct from old.qual_updated_by
    or new.qualified_at is distinct from old.qualified_at) then
    raise exception 'Use the qualification checklist to change the BANT / MEDDIC answers.';
  end if;
  if new.status is not distinct from old.status or new.status <> 'owner_approval_pending' or not quotation_editable(old.status) then
    return new;
  end if;
  if new.qual_complete or is_ceo() then return new; end if;
  select data into s from business_settings where key = 'qualification';
  if not coalesce((s->>'gate')::boolean, true) then return new; end if;
  if (new.created_at at time zone 'Asia/Kolkata')::date < coalesce((s->>'applies_from')::date, '2000-01-01'::date) then return new; end if;
  fw := coalesce(new.qual_framework,
                 qual_default_framework(new.consumer_type, coalesce(new.admin_capacity_kw, new.required_capacity_kw, new.recommended_capacity_kw)));
  ev := qual_evaluate(fw, new.qual_answers);
  raise exception 'QUALIFY FIRST: fill the % checklist on this quotation before sending it for CEO approval. Still to answer: %',
    upper(fw), (select string_agg(x, ' · ') from jsonb_array_elements_text(ev->'missing') x);
end $$;
drop trigger if exists qual_gate on quotation_requests;
create trigger qual_gate before update on quotation_requests
  for each row execute function qual_gate();

create or replace function set_qualification_gate(p_gate boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not is_admin() then raise exception 'Only the CEO can change this.'; end if;
  insert into business_settings (key, data, updated_by, updated_at)
  values ('qualification', jsonb_build_object('gate', p_gate, 'applies_from', ist_today()), auth.uid(), now())
  on conflict (key) do update set data = business_settings.data || jsonb_build_object('gate', p_gate),
                                  updated_by = auth.uid(), updated_at = now()
  returning data into v;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'qualification_gate', 'business_settings', 'qualification',
          case when p_gate then 'Qualification checklist required before CEO approval' else 'Qualification checklist no longer required' end);
  return v;
end $$;

-- ─── Everything the quotation screen needs ──────────────────────
create or replace function qualification_form(p_quotation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  q      quotation_requests%rowtype;
  v_def  text;
  v_fw   text;
  s      jsonb;
begin
  if not is_staff() then raise exception 'Sign in as staff.'; end if;
  if not can_read_quotation(p_quotation) then raise exception 'You do not have access to this quotation.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  v_def := qual_default_framework(q.consumer_type, coalesce(q.admin_capacity_kw, q.required_capacity_kw, q.recommended_capacity_kw));
  v_fw  := coalesce(q.qual_framework, v_def);
  select data into s from business_settings where key = 'qualification';
  return jsonb_build_object(
    'framework', v_fw, 'default_framework', v_def, 'chosen', q.qual_framework is not null,
    'answers', q.qual_answers, 'notes', q.qual_notes, 'next_step', q.qual_next_step,
    'eval', qual_evaluate(v_fw, q.qual_answers),
    'updated_at', q.qual_updated_at, 'updated_by_name', (select full_name from profiles where id = q.qual_updated_by),
    'qualified_at', q.qualified_at,
    'can_edit', (can_view_quotation(p_quotation) or can_allocate()) and q.status not in ('project_created','cancelled','rejected'),
    'can_switch', is_manager() and q.status not in ('project_created','cancelled','rejected'),
    'gate', coalesce((s->>'gate')::boolean, true)
            and (q.created_at at time zone 'Asia/Kolkata')::date >= coalesce((s->>'applies_from')::date, '2000-01-01'::date),
    'gate_on', coalesce((s->>'gate')::boolean, true), 'is_ceo', is_ceo(), 'is_admin', is_admin(),
    'questions', (select coalesce(jsonb_agg(jsonb_build_object('framework', framework, 'key', key, 'letter', letter, 'letter_name', letter_name,
                    'question', question, 'help', help, 'note_prompt', note_prompt, 'options', options, 'required', required) order by framework, sort), '[]')
                  from qual_questions where active),
    'log', (select coalesce(jsonb_agg(jsonb_build_object('framework', framework, 'score', score, 'grade', grade, 'complete', complete,
                    'by', saved_by_name, 'at', saved_at) order by saved_at desc), '[]')
            from (select * from quotation_qualification_log where quotation_id = p_quotation order by saved_at desc limit 10) l));
end $$;

-- ─── Does the grade predict the win? ─────────────────────────────
create or replace function qualification_insights(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not is_staff() then raise exception 'Sign in as staff.'; end if;
  with base as (
    select q.id, q.status, q.qual_grade, q.qual_complete, q.qual_framework, q.qual_answers, q.qual_score, q.project_id,
           coalesce(q.qual_framework, qual_default_framework(q.consumer_type, coalesce(q.admin_capacity_kw, q.required_capacity_kw, q.recommended_capacity_kw))) fw,
           case when q.project_id is not null or q.status = 'project_created' then 'won'
                when q.status in ('cancelled','rejected') then 'lost' else 'open' end outcome
    from quotation_requests q
    where (q.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and (can_view_all_quotations() or can_view_quotation(q.id))
  ), g as (
    select coalesce(qual_grade, 'none') grade, count(*) n,
           count(*) filter (where outcome = 'won') won, count(*) filter (where outcome = 'lost') lost,
           count(*) filter (where outcome = 'open') open
    from base group by 1
  ), letters as (
    select b.fw, l.key letter, l.value->>'name' name,
           sum((l.value->>'score')::int) score, sum((l.value->>'max')::int) max
    from base b, jsonb_each(qual_evaluate(b.fw, b.qual_answers)->'letters') l
    where b.qual_score is not null and b.outcome = 'open'
    group by 1, 2, 3
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'scored', (select count(*) from base where qual_score is not null),
    'complete', (select count(*) from base where qual_complete),
    'open', (select count(*) from base where outcome = 'open'),
    'open_unqualified', (select count(*) from base where outcome = 'open' and not qual_complete),
    'bant', (select count(*) from base where fw = 'bant'), 'meddic', (select count(*) from base where fw = 'meddic'),
    'grades', (select coalesce(jsonb_agg(jsonb_build_object('grade', grade, 'n', n, 'won', won, 'lost', lost, 'open', open,
                 'win_rate', case when won + lost > 0 then round(100.0 * won / (won + lost)) end) order by grade), '[]') from g),
    'letters', (select coalesce(jsonb_agg(jsonb_build_object('framework', fw, 'letter', letter, 'name', name,
                 'pct', case when max > 0 then round(100.0 * score / max) end) order by fw, letter), '[]') from letters)
  ) into v;
  return v;
end $$;

grant execute on function qual_evaluate(text, jsonb) to authenticated;
grant execute on function save_qualification(uuid, jsonb, jsonb, text, text) to authenticated;
grant execute on function set_qualification_gate(boolean) to authenticated;
grant execute on function qualification_form(uuid) to authenticated;
grant execute on function qualification_insights(date, date) to authenticated;
revoke execute on function qual_evaluate(text, jsonb) from anon;
revoke execute on function save_qualification(uuid, jsonb, jsonb, text, text) from anon;
revoke execute on function set_qualification_gate(boolean) from anon;
revoke execute on function qualification_form(uuid) from anon;
revoke execute on function qualification_insights(date, date) from anon;

-- ═══════════════════════════════════════════════════════════════
-- pipeline_forecast_v1.sql — Weighted forecast, sales KPIs and velocity, weekly pipeline review
--
--   * Deal value is ex-GST: the quotation's pre-GST price (admin_system_cost), else its GST-inclusive total ÷ 1.089
--     (70:30 at 5% / 18%), else kW × a default ₹/kW (marked "estimated").
--   * Each open deal has a stage probability (setting 'forecast', CEO-editable) and may have an override with a reason.
--     Weighted value = value × probability. Expected close date: set on the quotation; filled in automatically
--     (today + 30 days) when the quotation is shared; moving it later counts as a "slip".
--   * sales_forecast(): open pipeline by stage and by expected-close month, weighted, split home / C&I / agri,
--     against this month's job-card target; calibration = each stage's real win rate from closed deals
--     (ready to use after 6 months of history and 10+ closed deals).
--   * sales_kpis(from, to): win rate, average deal (₹ and ₹/kW), cycle days, velocity
--     (open deals × average deal × win rate ÷ cycle days), by source, lost reasons, 6-month trend, per person.
--   * pipeline_review(): the weekly review — stale deals, overdue follow-ups, closing this month, slipped dates,
--     no close date, new losses and wins this week; save_pipeline_review records that the review was held.
-- For the CEO, admin managers and the Business Development Manager. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table quotation_requests add column if not exists expected_close_date date;
alter table quotation_requests add column if not exists close_date_slips    int not null default 0;
alter table quotation_requests add column if not exists prob_override       int;
alter table quotation_requests add column if not exists prob_override_note  text;
alter table quotation_requests add column if not exists forecast_updated_by uuid references profiles(id) on delete set null;
alter table quotation_requests add column if not exists forecast_updated_at timestamptz;
do $$ begin
  alter table quotation_requests add constraint qr_prob_override_chk check (prob_override is null or prob_override between 0 and 100);
exception when duplicate_object then null; end $$;
create index if not exists qr_expected_close on quotation_requests (expected_close_date);

insert into business_settings (key, data) values ('forecast', jsonb_build_object(
  'probs',      jsonb_build_object('enquiry', 5, 'site_visit', 10, 'visited', 20, 'preparing', 25, 'ceo', 35, 'with_customer', 45, 'accepted', 85),
  'stale_days', jsonb_build_object('enquiry', 2, 'site_visit', 3, 'visited', 3, 'preparing', 3, 'ceo', 2, 'with_customer', 7, 'accepted', 5),
  'close_days', 30, 'price_per_kw', 55000, 'calibrated_at', null))
on conflict (key) do nothing;

create table if not exists pipeline_reviews (
  week_start   date primary key,
  notes        text,
  done_by      uuid references profiles(id) on delete set null,
  done_by_name text,
  done_at      timestamptz not null default now()
);
alter table pipeline_reviews enable row level security;
drop policy if exists "pipeline_reviews_read" on pipeline_reviews;
create policy "pipeline_reviews_read" on pipeline_reviews for select using (is_staff());
revoke insert, update, delete on pipeline_reviews from anon, authenticated;
grant select on pipeline_reviews to authenticated;

-- ─── Building blocks ─────────────────────────────────────────────
create or replace function pipeline_access()
returns boolean language sql stable security definer set search_path = public as $$
  select is_staff() and (is_manager() or coalesce(my_allocation_level(), '') = 'bdm');
$$;

create or replace function pipeline_stage(p_status text)
returns text language sql immutable as $$
  select case
    when p_status in ('new','sales_review','site_details_pending') then 'enquiry'
    when p_status = 'site_visit_scheduled' then 'site_visit'
    when p_status in ('site_visit_done','technical_review') then 'visited'
    when p_status in ('drafted','more_info_requested') then 'preparing'
    when p_status in ('owner_approval_pending','approved') then 'ceo'
    when p_status = 'sent_to_customer' then 'with_customer'
    when p_status in ('customer_accepted','advance_pending') then 'accepted'
    when p_status = 'project_created' then 'won'
    else 'lost' end;
$$;

create or replace function pipeline_segment(p_consumer text)
returns text language sql immutable as $$
  select case when p_consumer in ('commercial','industrial','institution') then 'ci'
              when p_consumer = 'agricultural' then 'agri' else 'home' end;
$$;

create or replace function forecast_cfg()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select data from business_settings where key = 'forecast'), '{}'::jsonb);
$$;

-- ex-GST value; estimated = no price on the quotation yet
create or replace function deal_value(p quotation_requests)
returns numeric language sql stable security definer set search_path = public as $$
  select round(coalesce(nullif(p.admin_system_cost, 0),
                        nullif(p.admin_total_cost, 0) / 1.089,
                        nullif(p.total_cost_before_subsidy, 0) / 1.089,
                        coalesce(p.admin_capacity_kw, p.required_capacity_kw, p.recommended_capacity_kw, 0)
                          * coalesce((forecast_cfg()->>'price_per_kw')::numeric, 55000)), 2);
$$;
create or replace function deal_value_estimated(p quotation_requests)
returns boolean language sql immutable as $$
  select coalesce(nullif(p.admin_system_cost, 0), nullif(p.admin_total_cost, 0), nullif(p.total_cost_before_subsidy, 0)) is null;
$$;
create or replace function deal_prob(p quotation_requests)
returns int language sql stable security definer set search_path = public as $$
  select case pipeline_stage(p.status) when 'won' then 100 when 'lost' then 0
    else coalesce(p.prob_override, (forecast_cfg()->'probs'->>pipeline_stage(p.status))::int, 0) end;
$$;
create or replace function deal_lost_at(p_quotation uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select max(created_at) from quotation_status_history where quotation_id = p_quotation and to_status in ('cancelled','rejected');
$$;
create or replace function deal_owner(p quotation_requests)
returns uuid language sql immutable as $$
  select coalesce(p.follow_up_manager_id, p.assigned_sales_id, p.created_by);
$$;

-- Close date on sharing; forecast fields change only through set_deal_forecast()
create or replace function forecast_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and coalesce(current_setting('greenergy.forecasting', true), '') <> 'on'
     and coalesce(current_setting('greenergy.converting', true), '') <> 'on' and (
       new.expected_close_date is distinct from old.expected_close_date or new.close_date_slips is distinct from old.close_date_slips
    or new.prob_override is distinct from old.prob_override or new.prob_override_note is distinct from old.prob_override_note
    or new.forecast_updated_by is distinct from old.forecast_updated_by or new.forecast_updated_at is distinct from old.forecast_updated_at) then
    raise exception 'Use the Forecast box on the quotation to change the close date or win chance.';
  end if;
  if new.status = 'sent_to_customer' and old.status is distinct from 'sent_to_customer' and new.expected_close_date is null then
    new.expected_close_date := ist_today() + coalesce((forecast_cfg()->>'close_days')::int, 30);
  end if;
  return new;
end $$;
-- Named to run after the other quotation triggers (they fire in name order), so the role checks see the
-- person's own change and the automatic close date is added afterwards.
drop trigger if exists forecast_guard on quotation_requests;
drop trigger if exists zz_forecast_guard on quotation_requests;
create trigger zz_forecast_guard before update on quotation_requests for each row execute function forecast_guard();

-- ─── One deal ────────────────────────────────────────────────────
create or replace function deal_forecast(p_quotation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q quotation_requests%rowtype; v numeric; pr int; st text;
begin
  if not can_read_quotation(p_quotation) then raise exception 'You do not have access to this quotation.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  v := deal_value(q); pr := deal_prob(q); st := pipeline_stage(q.status);
  return jsonb_build_object('stage', st, 'value', v, 'estimated', deal_value_estimated(q),
    'default_prob', (forecast_cfg()->'probs'->>st)::int, 'override', q.prob_override, 'override_note', q.prob_override_note,
    'prob', pr, 'weighted', round(v * pr / 100.0, 2), 'expected_close_date', q.expected_close_date, 'slips', q.close_date_slips,
    'updated_at', q.forecast_updated_at, 'updated_by_name', (select full_name from profiles where id = q.forecast_updated_by),
    'open', st not in ('won','lost'),
    'can_edit', (can_view_quotation(p_quotation) or can_allocate()) and st not in ('won','lost'));
end $$;

create or replace function set_deal_forecast(p_quotation uuid, p_close date, p_prob int default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  q      quotation_requests%rowtype;
  v_note text := nullif(left(trim(coalesce(p_note, '')), 300), '');
  v_slip int := 0;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Sign in as staff.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  if not (can_view_quotation(p_quotation) or can_allocate()) then raise exception 'Only the people working on this quotation can change its forecast.'; end if;
  if pipeline_stage(q.status) in ('won','lost') then raise exception 'This quotation is closed.'; end if;
  if p_close is not null and p_close is distinct from q.expected_close_date then
    if p_close < ist_today() then raise exception 'The expected close date cannot be in the past.'; end if;
    if p_close > ist_today() + 730 then raise exception 'Choose a close date within two years.'; end if;
    if q.expected_close_date is not null and p_close > q.expected_close_date then v_slip := 1; end if;
  end if;
  if p_close is null and q.expected_close_date is not null then raise exception 'Choose the expected close date.'; end if;
  if p_prob is not null and (p_prob < 0 or p_prob > 100) then raise exception 'The win chance must be 0–100%%.'; end if;
  if p_prob is not null and p_prob is distinct from q.prob_override and coalesce(length(v_note), 0) < 5 then
    raise exception 'Say why this deal''s win chance is different from the stage''s usual chance.';
  end if;

  -- Only the forecast fields change here, so the per-role field checks are skipped (as for a customer rename)
  perform set_config('greenergy.forecasting', 'on', true);
  perform set_config('greenergy.converting', 'on', true);
  update quotation_requests set
    expected_close_date = p_close,
    close_date_slips    = close_date_slips + v_slip,
    prob_override       = p_prob,
    prob_override_note  = case when p_prob is null then null else coalesce(v_note, prob_override_note) end,
    forecast_updated_by = auth.uid(), forecast_updated_at = now()
  where id = p_quotation;
  perform set_config('greenergy.forecasting', '', true);
  perform set_config('greenergy.converting', '', true);

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'deal_forecast', 'quotation_requests', p_quotation,
          coalesce(q.quotation_number, '') || ': close ' || coalesce(to_char(q.expected_close_date, 'DD Mon YYYY'), '—') || ' → '
          || coalesce(to_char(p_close, 'DD Mon YYYY'), '—') || case when v_slip = 1 then ' (slipped)' else '' end
          || ', win chance ' || coalesce(p_prob::text || '%', 'stage default') || coalesce(' — ' || v_note, ''));
  return deal_forecast(p_quotation);
end $$;

-- ─── Forecast ────────────────────────────────────────────────────
create or replace function sales_forecast(p_months int default 4)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  cfg    jsonb := forecast_cfg();
  today  date  := ist_today();
  m0     date  := date_trunc('month', ist_today())::date;
  tgt    jsonb;
  v      jsonb;
  first_close date;
begin
  if not pipeline_access() then raise exception 'For the CEO, admin managers and the Business Development Manager.'; end if;
  tgt := business_target(m0);
  select least(min(q.converted_at), min(h.created_at))::date into first_close
    from quotation_requests q left join quotation_status_history h on h.quotation_id = q.id and h.to_status in ('cancelled','rejected')
   where q.converted_at is not null or h.id is not null;

  with open as (
    select q.id, q.quotation_number, q.customer_name, q.status, pipeline_stage(q.status) stage, pipeline_segment(q.consumer_type) seg,
           deal_value(q) val, deal_prob(q) prob, q.expected_close_date ecd, q.lead_temperature, q.qual_grade
    from quotation_requests q
    where pipeline_stage(q.status) not in ('won','lost')
  ), w as (select *, round(val * prob / 100.0, 2) wv from open),
  months as (select (m0 + make_interval(months => i))::date m from generate_series(0, greatest(p_months, 1) - 1) i),
  -- Every closed deal of the last 12 months and the furthest stage it reached
  closed as (
    select q.id, q.converted_at is not null won,
           array(select distinct pipeline_stage(x) from quotation_status_history h, unnest(array[h.from_status, h.to_status]) x where h.quotation_id = q.id and x is not null)
             || array[pipeline_stage(q.status)] stages
    from quotation_requests q
    where (q.converted_at is not null and q.converted_at >= now() - interval '12 months')
       or (q.status in ('cancelled','rejected') and coalesce(deal_lost_at(q.id), q.updated_at) >= now() - interval '12 months')
  ), stages as (
    select * from (values ('enquiry',1),('site_visit',2),('visited',3),('preparing',4),('ceo',5),('with_customer',6),('accepted',7)) s(k, o)
  ), reach as (
    -- reached a stage = got there or further (later stages imply the earlier ones); every deal starts as an enquiry
    -- and a won deal passed every stage
    select s.k, s.o, c.id, c.won
    from stages s join closed c on s.o = 1 or c.won
                                 or exists (select 1 from unnest(c.stages) x join stages s2 on s2.k = x where s2.o >= s.o)
  )
  select jsonb_build_object(
    'today', today, 'month', m0,
    'probs', cfg->'probs', 'stale_days', cfg->'stale_days', 'close_days', cfg->'close_days', 'price_per_kw', cfg->'price_per_kw',
    'calibrated_at', cfg->'calibrated_at',
    'target', jsonb_build_object('min', tgt->'min', 'max', tgt->'max', 'won', tgt->'count', 'days_in_month', tgt->'days_in_month', 'day_of_month', tgt->'day_of_month'),
    'totals', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(val), 0), 'weighted', coalesce(sum(wv), 0),
                 'expected_jobs', round(coalesce(sum(prob), 0) / 100.0, 1),
                 'estimated', count(*) filter (where deal_value_estimated(q))) from w join quotation_requests q using (id)),
    'stages', (select coalesce(jsonb_agg(jsonb_build_object('stage', s.k, 'prob', (cfg->'probs'->>s.k)::int,
                 'n', (select count(*) from w where w.stage = s.k),
                 'value', (select coalesce(sum(val), 0) from w where w.stage = s.k),
                 'weighted', (select coalesce(sum(wv), 0) from w where w.stage = s.k)) order by s.o), '[]') from stages s),
    'months', (select coalesce(jsonb_agg(jsonb_build_object('month', m.m,
                 'n', (select count(*) from w where date_trunc('month', w.ecd) = m.m),
                 'value', (select coalesce(sum(val), 0) from w where date_trunc('month', w.ecd) = m.m),
                 'weighted', (select coalesce(sum(wv), 0) from w where date_trunc('month', w.ecd) = m.m),
                 'expected_jobs', (select round(coalesce(sum(prob), 0) / 100.0, 1) from w where date_trunc('month', w.ecd) = m.m),
                 'segments', (select coalesce(jsonb_object_agg(seg, x), '{}') from (
                     select seg, jsonb_build_object('n', count(*), 'weighted', sum(wv)) x from w where date_trunc('month', w.ecd) = m.m group by seg) z)
               ) order by m.m), '[]') from months m),
    'slipped', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(val), 0), 'weighted', coalesce(sum(wv), 0)) from w where ecd < today),
    'no_date', (select jsonb_build_object('n', count(*), 'value', coalesce(sum(val), 0), 'weighted', coalesce(sum(wv), 0)) from w where ecd is null),
    'later', (select jsonb_build_object('n', count(*), 'weighted', coalesce(sum(wv), 0)) from w
              where ecd >= (m0 + make_interval(months => greatest(p_months, 1)))::date),
    'segments', (select coalesce(jsonb_object_agg(seg, x), '{}') from (
                   select seg, jsonb_build_object('n', count(*), 'value', sum(val), 'weighted', sum(wv)) x from w group by seg) z),
    'calibration', jsonb_build_object(
       'months_of_history', case when first_close is null then 0 else ((today - first_close) / 30) end,
       'closed', (select count(*) from closed),
       'ready', first_close is not null and (today - first_close) >= 180 and (select count(*) from closed) >= 10,
       'stages', (select coalesce(jsonb_agg(jsonb_build_object('stage', s.k,
                    'reached', (select count(distinct r.id) from reach r where r.k = s.k),
                    'won', (select count(distinct r.id) from reach r where r.k = s.k and r.won),
                    'rate', (select case when count(distinct r.id) > 0 then round(100.0 * count(distinct r.id) filter (where r.won) / count(distinct r.id)) end
                             from reach r where r.k = s.k)) order by s.o), '[]') from stages s)),
    'top', (select coalesce(jsonb_agg(x), '[]') from (
              select jsonb_build_object('id', id, 'number', quotation_number, 'customer', customer_name, 'stage', stage, 'value', val,
                       'prob', prob, 'weighted', wv, 'close', ecd, 'hot', lead_temperature = 'hot', 'grade', qual_grade) x
              from w where ecd is not null and ecd < (m0 + interval '1 month')::date order by wv desc limit 15) t)
  ) into v;
  return v;
end $$;

create or replace function set_forecast_settings(p_probs jsonb, p_stale jsonb, p_close_days int, p_price numeric, p_calibrated boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k text; v jsonb;
begin
  if not is_admin() then raise exception 'Only the CEO can change the forecast settings.'; end if;
  foreach k in array array['enquiry','site_visit','visited','preparing','ceo','with_customer','accepted'] loop
    if coalesce((p_probs->>k)::int, -1) not between 0 and 100 then raise exception 'Each stage needs a win chance between 0 and 100%%.'; end if;
    if coalesce((p_stale->>k)::int, -1) not between 1 and 90 then raise exception 'Each stage needs a "stale after" of 1–90 days.'; end if;
  end loop;
  if p_close_days not between 1 and 365 then raise exception 'Default close days must be 1–365.'; end if;
  if p_price is null or p_price < 1000 or p_price > 1000000 then raise exception 'Enter a sensible ₹ per kW.'; end if;
  update business_settings set data = data || jsonb_build_object('probs', p_probs, 'stale_days', p_stale, 'close_days', p_close_days, 'price_per_kw', p_price)
           || case when p_calibrated then jsonb_build_object('calibrated_at', now()) else '{}'::jsonb end,
         updated_by = auth.uid(), updated_at = now()
   where key = 'forecast' returning data into v;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'forecast_settings', 'business_settings', 'forecast',
          'Stage win chances ' || p_probs::text || case when p_calibrated then ' (from real history)' else '' end);
  return v;
end $$;

-- ─── KPIs and velocity ───────────────────────────────────────────
create or replace function sales_kpis(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v jsonb;
  m0 date := date_trunc('month', ist_today())::date;
begin
  if not pipeline_access() then raise exception 'For the CEO, admin managers and the Business Development Manager.'; end if;
  with deals as (
    select q.*, deal_value(q) val, coalesce(q.admin_capacity_kw, q.required_capacity_kw, q.recommended_capacity_kw) kw,
           pipeline_stage(q.status) stage, deal_owner(q) owner, deal_prob(q) prob,
           (q.converted_at at time zone 'Asia/Kolkata')::date won_on,
           (case when q.status in ('cancelled','rejected') then coalesce(deal_lost_at(q.id), q.updated_at) end at time zone 'Asia/Kolkata')::date lost_on,
           extract(epoch from (q.converted_at - q.created_at)) / 86400.0 cycle
    from quotation_requests q
  ), won as (select * from deals where won_on between p_from and p_to),
     lost as (select * from deals where lost_on between p_from and p_to),
     open as (select * from deals where stage not in ('won','lost')),
  k as (
    select (select count(*) from won) n_won, (select count(*) from lost) n_lost,
           (select avg(val) from won) avg_val, (select sum(val) from won) sum_val,
           (select sum(val) / nullif(sum(kw), 0) from won where kw > 0) per_kw,
           (select avg(cycle) from won) avg_cycle,
           (select percentile_cont(0.5) within group (order by cycle) from won) med_cycle,
           (select count(*) from open) n_open, (select sum(val) from open) open_val
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'won', k.n_won, 'lost', k.n_lost,
    'win_rate', case when k.n_won + k.n_lost > 0 then round(100.0 * k.n_won / (k.n_won + k.n_lost), 1) end,
    'won_value', coalesce(k.sum_val, 0), 'avg_deal', round(k.avg_val), 'per_kw', round(k.per_kw),
    'avg_cycle', round(k.avg_cycle::numeric, 1), 'median_cycle', round(k.med_cycle::numeric, 1),
    'open', k.n_open, 'open_value', coalesce(k.open_val, 0),
    -- Velocity = opportunities × average deal value × win rate ÷ cycle days  (₹ per day)
    'velocity_day', case when k.n_won + k.n_lost > 0 and k.avg_cycle > 0
                         then round(k.n_open * k.avg_val * (k.n_won::numeric / (k.n_won + k.n_lost)) / k.avg_cycle::numeric) end,
    'by_source', (select coalesce(jsonb_agg(x order by (x->>'leads')::int desc), '[]') from (
        select jsonb_build_object('source', coalesce(source, 'other'), 'leads', count(*),
                 'won', count(*) filter (where stage = 'won'), 'lost', count(*) filter (where stage = 'lost'),
                 'open', count(*) filter (where stage not in ('won','lost')),
                 'win_rate', case when count(*) filter (where stage in ('won','lost')) > 0
                                  then round(100.0 * count(*) filter (where stage = 'won') / count(*) filter (where stage in ('won','lost'))) end,
                 'won_value', coalesce(sum(val) filter (where stage = 'won'), 0)) x
        from deals where (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to group by coalesce(source, 'other')) s),
    'lost_reasons', (select coalesce(jsonb_agg(jsonb_build_object('code', code, 'n', n) order by n desc), '[]') from (
        select coalesce(lost_reason_code, 'not_given') code, count(*) n from lost group by 1) r),
    'trend', (select coalesce(jsonb_agg(jsonb_build_object('month', m,
        'won', (select count(*) from deals where date_trunc('month', won_on) = m),
        'lost', (select count(*) from deals where date_trunc('month', lost_on) = m),
        'value', (select coalesce(sum(val), 0) from deals where date_trunc('month', won_on) = m),
        'per_kw', (select round(sum(val) / nullif(sum(kw), 0)) from deals where date_trunc('month', won_on) = m and kw > 0),
        'cycle', (select round(avg(cycle)::numeric, 1) from deals where date_trunc('month', won_on) = m)) order by m), '[]')
        from (select (m0 - make_interval(months => i))::date m from generate_series(0, 5) i) mm),
    'people', (select coalesce(jsonb_agg(x order by (x->>'weighted')::numeric desc nulls last), '[]') from (
        select jsonb_build_object('id', p.id, 'name', p.full_name,
                 'open', (select count(*) from open where owner = p.id),
                 'open_value', (select coalesce(sum(val), 0) from open where owner = p.id),
                 'weighted', (select coalesce(round(sum(val * prob / 100.0)), 0) from open where owner = p.id),
                 'won', (select count(*) from won where owner = p.id), 'lost', (select count(*) from lost where owner = p.id),
                 'won_value', (select coalesce(sum(val), 0) from won where owner = p.id),
                 'overdue', (select count(*) from open where owner = p.id and next_follow_up_date < ist_today())) x
        from profiles p
        where exists (select 1 from deals d where d.owner = p.id and (d.stage not in ('won','lost') or d.won_on between p_from and p_to or d.lost_on between p_from and p_to))) z)
  ) into v from k;
  return v;
end $$;

-- ─── Weekly pipeline review ──────────────────────────────────────
create or replace function pipeline_review(p_today date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  today date := coalesce(p_today, ist_today());
  wk    date := today - ((extract(isodow from today)::int) - 1);   -- Monday
  m0    date := date_trunc('month', today)::date;
  cfg   jsonb := forecast_cfg();
  v     jsonb;
begin
  if not pipeline_access() then raise exception 'For the CEO, admin managers and the Business Development Manager.'; end if;
  with deals as (
    select q.id, q.quotation_number, q.customer_name, q.status, q.next_follow_up_date, q.expected_close_date, q.close_date_slips,
           q.lead_temperature, q.qual_grade, q.lost_reason_code, q.lost_reason, q.converted_at, q.job_number,
           pipeline_stage(q.status) stage, deal_value(q) val, deal_prob(q) prob, deal_owner(q) owner,
           coalesce((select max(h.created_at) from quotation_status_history h where h.quotation_id = q.id and h.to_status = q.status), q.created_at) stage_since,
           greatest(q.updated_at,
                    coalesce((select max(f.created_at) from quotation_follow_ups f where f.quotation_id = q.id), q.created_at),
                    coalesce((select max(h.created_at) from quotation_status_history h where h.quotation_id = q.id), q.created_at)) last_touch
    from quotation_requests q
  ), d as (
    select deals.*, (select full_name from profiles where id = owner) owner_name,
           (today - (stage_since at time zone 'Asia/Kolkata')::date) days_in_stage,
           (today - (last_touch at time zone 'Asia/Kolkata')::date) idle_days,
           round(val * prob / 100.0, 2) wv
    from deals
  ), row_of as (
    select id, jsonb_build_object('id', id, 'number', quotation_number, 'customer', customer_name, 'status', status, 'stage', stage,
             'value', val, 'prob', prob, 'weighted', wv, 'owner', owner_name, 'close', expected_close_date, 'slips', close_date_slips,
             'follow_up', next_follow_up_date, 'days_in_stage', days_in_stage, 'idle_days', idle_days,
             'hot', lead_temperature = 'hot', 'grade', qual_grade) j
    from d
  )
  select jsonb_build_object(
    'today', today, 'week_start', wk, 'week_end', wk + 6, 'month', m0, 'stale_days', cfg->'stale_days',
    'stale', (select coalesce(jsonb_agg(r.j order by d.wv desc), '[]') from d join row_of r using (id)
              where d.stage not in ('won','lost') and d.days_in_stage > coalesce((cfg->'stale_days'->>d.stage)::int, 7)),
    'overdue', (select coalesce(jsonb_agg(r.j || jsonb_build_object('days_overdue', today - d.next_follow_up_date) order by d.next_follow_up_date, d.wv desc), '[]')
                from d join row_of r using (id) where d.stage not in ('won','lost') and d.next_follow_up_date < today),
    'closing', (select coalesce(jsonb_agg(r.j order by d.wv desc), '[]') from d join row_of r using (id)
                where d.stage not in ('won','lost') and d.expected_close_date >= today and d.expected_close_date < (m0 + interval '1 month')::date),
    'slipped', (select coalesce(jsonb_agg(r.j order by d.expected_close_date), '[]') from d join row_of r using (id)
                where d.stage not in ('won','lost') and d.expected_close_date < today),
    'no_date', (select coalesce(jsonb_agg(r.j order by d.wv desc), '[]') from d join row_of r using (id)
                where d.stage in ('with_customer','accepted') and d.expected_close_date is null),
    'losses', (select coalesce(jsonb_agg(r.j || jsonb_build_object('reason', d.lost_reason_code, 'note', d.lost_reason,
                   'lost_at', deal_lost_at(d.id),
                   'lost_by', (select h.changed_by_name from quotation_status_history h where h.quotation_id = d.id and h.to_status in ('cancelled','rejected') order by h.created_at desc limit 1))
                 order by deal_lost_at(d.id) desc), '[]')
               from d join row_of r using (id) where d.stage = 'lost' and deal_lost_at(d.id) >= (today - 7)::timestamp at time zone 'Asia/Kolkata'),
    'wins', (select coalesce(jsonb_agg(r.j || jsonb_build_object('job_number', d.job_number, 'won_at', d.converted_at) order by d.converted_at desc), '[]')
             from d join row_of r using (id) where d.stage = 'won' and d.converted_at >= (today - 7)::timestamp at time zone 'Asia/Kolkata'),
    'summary', (select jsonb_build_object('open', count(*), 'value', coalesce(sum(val), 0), 'weighted', coalesce(sum(wv), 0),
                  'closing_weighted', coalesce(sum(wv) filter (where expected_close_date >= m0 and expected_close_date < (m0 + interval '1 month')::date), 0))
                from d where stage not in ('won','lost')),
    'review', (select to_jsonb(x) from pipeline_reviews x where week_start = wk),
    'past_reviews', (select coalesce(jsonb_agg(to_jsonb(x) order by week_start desc), '[]') from (select * from pipeline_reviews order by week_start desc limit 8) x)
  ) into v;
  return v;
end $$;

create or replace function save_pipeline_review(p_week date, p_notes text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_wk date := p_week - ((extract(isodow from p_week)::int) - 1); r pipeline_reviews%rowtype;
begin
  if not pipeline_access() then raise exception 'For the CEO, admin managers and the Business Development Manager.'; end if;
  if length(trim(coalesce(p_notes, ''))) < 10 then raise exception 'Write the main decisions from the review (at least a line).'; end if;
  if v_wk > ist_today() or v_wk < ist_today() - 14 then raise exception 'Record the review for this week or last week.'; end if;
  insert into pipeline_reviews (week_start, notes, done_by, done_by_name, done_at)
  values (v_wk, left(trim(p_notes), 3000), auth.uid(), my_name(), now())
  on conflict (week_start) do update set notes = excluded.notes, done_by = excluded.done_by, done_by_name = excluded.done_by_name, done_at = now()
  returning * into r;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'pipeline_review', 'pipeline_reviews', v_wk::text, 'Weekly pipeline review recorded for week of ' || to_char(v_wk, 'DD Mon YYYY'));
  return to_jsonb(r);
end $$;

grant execute on function deal_forecast(uuid), set_deal_forecast(uuid, date, int, text), sales_forecast(int),
  set_forecast_settings(jsonb, jsonb, int, numeric, boolean), sales_kpis(date, date), pipeline_review(date),
  save_pipeline_review(date, text), pipeline_access() to authenticated;
revoke execute on function deal_forecast(uuid), set_deal_forecast(uuid, date, int, text), sales_forecast(int),
  set_forecast_settings(jsonb, jsonb, int, numeric, boolean), sales_kpis(date, date), pipeline_review(date),
  save_pipeline_review(date, text) from anon;

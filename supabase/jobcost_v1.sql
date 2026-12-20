-- Job costing + Earned Value Management (GIOMS · Profitability) (20 Dec 2026)
-- Every job card (project) gets a budget, actual costs and an earned-value health check.
--   · Budget (BAC): the cost subtotal of the quotation's costing (before profit and GST). Without a costing:
--     revenue before GST × (1 − target margin), marked "estimate". The CEO can set the budget by hand (with a note).
--   · Revenue before GST: the quotation's pre-GST price, else the order value ÷ (1 + effective GST).
--   · Actual cost (AC): cost lines entered on the job card (material, transport, subcontract, DISCOM / liaison
--     fees, other, and labour paid outside attendance) + labour from attendance hours on the job × hourly rate
--     (one company rate; the CEO may set a rate per person). Lines are never deleted: they are voided with a reason.
--   · Earned value (EV) = budget × weighted share of milestones done (weights per stage, CEO-editable;
--     skipped stages are left out). Planned value (PV) = budget × weighted share of milestones whose planned date
--     has passed.
--   · CPI = EV ÷ AC (below 1: over budget). SPI = EV ÷ PV (below 1: behind plan).
--     EAC (forecast final cost) = AC + (BAC − EV) ÷ CPI; forecast margin = revenue − EAC.
-- Access: margins, budgets and EVM only for the CEO and staff with "prices and margin" access (can_edit_margin()).
-- The CEO, admin managers, Project Managers and the job's admin officer can enter cost lines; without margin
-- access they see only the lines they entered.
-- Money is in rupees before GST. Needs pricing_v1.sql, workflow_v2.sql, growth_v1.sql and project_manager_v1.sql.
-- Safe to run more than once.

insert into business_settings (key, data) values ('job_costing', jsonb_build_object(
  'labour_rate_hour', 125,
  'target_margin_pct', 20,
  'gst_effective_pct', 8.9,
  'cpi_warn', 0.95,
  'spi_warn', 0.90,
  'weights', jsonb_build_object(
    'order_confirmed', 3, 'site_survey', 4, 'design', 4, 'pmsg_application', 1, 'discom_application', 2,
    'material_procurement', 8, 'material_delivery', 25, 'structure_work', 15, 'panel_installation', 15,
    'inverter_electrical', 12, 'testing', 4, 'discom_inspection', 2, 'net_meter_sync', 2, 'commissioning', 2,
    'handover', 1)))
on conflict (key) do nothing;

-- ═══ Tables ═══
alter table projects add column if not exists cost_budget      numeric check (cost_budget is null or cost_budget >= 0);
alter table projects add column if not exists cost_budget_note text;

create table if not exists job_costs (
  id             uuid primary key default gen_random_uuid(),
  project_id     uuid not null references projects(id) on delete cascade,
  category       text not null check (category in ('material', 'labour', 'transport', 'subcontract', 'liaison', 'other')),
  description    text not null,
  qty            numeric not null default 1 check (qty > 0),
  unit           text,
  rate           numeric not null check (rate >= 0),
  amount         numeric not null check (amount >= 0),
  cost_date      date not null,
  vendor         text,
  bill_ref       text,
  entered_by     uuid references profiles(id) on delete set null,
  entered_by_name text,
  created_at     timestamptz not null default now(),
  voided_at      timestamptz,
  voided_by_name text,
  void_reason    text
);
create index if not exists job_costs_project on job_costs (project_id) where voided_at is null;
alter table job_costs enable row level security;
drop policy if exists "job_costs_read" on job_costs;
create policy "job_costs_read" on job_costs for select using (can_edit_margin() or entered_by = auth.uid());
revoke insert, update, delete on job_costs from anon, authenticated;

-- Hourly labour rate per person (CEO only; falls back to the company rate)
create table if not exists labour_rates (
  employee_id uuid primary key references profiles(id) on delete cascade,
  rate_hour   numeric check (rate_hour is null or rate_hour >= 0),   -- null: the company rate
  updated_at  timestamptz not null default now()
);
alter table labour_rates enable row level security;
drop policy if exists "labour_rates_read" on labour_rates;
create policy "labour_rates_read" on labour_rates for select using (is_admin());
revoke insert, update, delete on labour_rates from anon, authenticated;

-- ═══ Building blocks ═══
create or replace function job_cost_cfg()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce((select data from business_settings where key = 'job_costing'), '{}'::jsonb);
$$;

create or replace function can_enter_job_cost(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select can_edit_margin() or is_manager() or is_project_manager()
      or exists (select 1 from projects p where p.id = p_project and p.admin_officer_id = auth.uid());
$$;

-- Which cost bucket a quotation-costing line falls in (by its label)
create or replace function job_cost_bucket(p_label text)
returns text language sql immutable as $$
  select case
    when p_label ~* '(labou?r|install|erection|fitting|manpower|workman)' then 'labour'
    when p_label ~* '(transport|freight|logistic|delivery|vehicle|crane)' then 'transport'
    when p_label ~* '(liaison|discom|net ?meter|approval|fee|license|licence|registration|ceig|inspection)' then 'liaison'
    when p_label ~* '(civil|subcontract|contractor)' then 'subcontract'
    else 'material' end;
$$;

-- Revenue before GST
create or replace function job_revenue(p_project uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select round(coalesce(nullif(q.admin_system_cost, 0),
                        p.order_value / (1 + coalesce((job_cost_cfg()->>'gst_effective_pct')::numeric, 8.9) / 100), 0), 2)
    from projects p left join quotation_requests q on q.id = p.quotation_id
   where p.id = p_project;
$$;

-- Labour hours and cost from attendance on the job
create or replace function job_labour(p_project uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'hours', round(coalesce(sum(a.total_hours), 0), 2),
    'cost',  round(coalesce(sum(a.total_hours * coalesce(r.rate_hour, (job_cost_cfg()->>'labour_rate_hour')::numeric, 0)), 0), 2),
    'people', count(distinct a.employee_id))
    from attendance a left join labour_rates r on r.employee_id = a.employee_id
   where a.project_id = p_project and a.total_hours > 0;
$$;

-- The full costing and earned-value picture of one job (no access check: callers check)
create or replace function job_cost_calc(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare cfg jsonb := job_cost_cfg();
        p projects;
        cost jsonb;
        today date := (now() at time zone 'Asia/Kolkata')::date;
        revenue numeric; bac numeric; src text;
        planned jsonb := '{}'::jsonb;
        lab jsonb; by_cat jsonb; lines_ac numeric; ac numeric;
        w_total numeric; w_done numeric; w_due numeric;
        pct numeric; pct_plan numeric; ev numeric; pv numeric; cpi numeric; spi numeric; eac numeric;
        margin_pct numeric := coalesce((cfg->>'target_margin_pct')::numeric, 20);
begin
  select * into p from projects where id = p_project;
  if not found then return null; end if;
  revenue := job_revenue(p_project);
  select c.data into cost from quotation_costings c where c.quotation_id = p.quotation_id;

  if p.cost_budget is not null then
    bac := p.cost_budget; src := 'manual';
  elsif cost is not null and coalesce((cost->>'subtotal')::numeric, 0) > 0 then
    bac := (cost->>'subtotal')::numeric; src := 'costing';
  else
    bac := round(revenue * (1 - margin_pct / 100), 2); src := 'estimate';
  end if;

  -- planned cost per bucket (only when the budget is the quotation costing)
  if src = 'costing' and jsonb_typeof(cost->'lines') = 'array' then
    select coalesce(jsonb_object_agg(b, amt), '{}'::jsonb) into planned
      from (select job_cost_bucket(l->>'label') b, round(sum(coalesce((l->>'amount')::numeric, 0)), 2) amt
              from jsonb_array_elements(cost->'lines') l group by 1) x;
  end if;

  lab := job_labour(p_project);
  select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb), coalesce(sum(amt), 0) into by_cat, lines_ac
    from (select category, round(sum(amount), 2) amt from job_costs
           where project_id = p_project and voided_at is null group by category) x;
  ac := lines_ac + coalesce((lab->>'cost')::numeric, 0);

  -- earned value from milestones (weights; skipped stages left out)
  select coalesce(sum(w), 0),
         coalesce(sum(w) filter (where s.status = 'completed'), 0),
         coalesce(sum(w) filter (where s.planned_date is not null and s.planned_date <= today), 0)
    into w_total, w_done, w_due
    from project_stage_history s
    cross join lateral (select coalesce((cfg->'weights'->>s.stage_code)::numeric, 0) w) ww
   where s.project_id = p_project and s.status <> 'skipped';
  if p.status = 'completed' then w_done := w_total; end if;
  pct := case when w_total > 0 then w_done / w_total else 0 end;
  pct_plan := case when w_total > 0 then w_due / w_total else 0 end;
  ev := round(bac * pct, 2);
  pv := round(bac * pct_plan, 2);
  cpi := case when ac > 0 then round(ev / ac, 2) end;
  spi := case when pv > 0 then round(ev / pv, 2) end;
  eac := round(case when p.status = 'completed' then ac
                    when cpi is not null and cpi > 0 then ac + (bac - ev) / cpi
                    else greatest(bac, ac) end, 2);

  return jsonb_build_object(
    'project_id', p.id, 'project_number', p.project_number, 'job_number', p.job_number, 'name', p.name,
    'customer_name', p.customer_name, 'status', p.status, 'capacity_kwp', p.capacity_kwp,
    'start_date', p.start_date, 'target', p.target_commissioning, 'completed_on', p.actual_completion,
    'revenue', revenue, 'bac', bac, 'bac_source', src, 'budget_note', p.cost_budget_note, 'planned', planned,
    'ac', round(ac, 2), 'by_category', by_cat, 'labour', lab,
    'pct_complete', round(pct * 100, 1), 'pct_planned', round(pct_plan * 100, 1),
    'ev', ev, 'pv', pv, 'cpi', cpi, 'spi', spi,
    'cv', round(ev - ac, 2), 'sv', round(ev - pv, 2),
    'eac', eac, 'etc', round(greatest(eac - ac, 0), 2), 'vac', round(bac - eac, 2),
    'planned_margin', round(revenue - bac, 2),
    'planned_margin_pct', case when revenue > 0 then round((revenue - bac) / revenue * 100, 1) end,
    'forecast_margin', round(revenue - eac, 2),
    'forecast_margin_pct', case when revenue > 0 then round((revenue - eac) / revenue * 100, 1) end,
    'per_kw_cost', case when p.capacity_kwp > 0 then round(eac / p.capacity_kwp) end,
    'flag', case
      when ac = 0 and pct > 0 then 'no_costs'
      when cpi is not null and cpi < coalesce((cfg->>'cpi_warn')::numeric, 0.95) then 'over_budget'
      when spi is not null and spi < coalesce((cfg->>'spi_warn')::numeric, 0.90) and p.status <> 'completed' then 'behind'
      when revenue > 0 and revenue - eac < 0 then 'loss'
      else 'ok' end);
end;$$;
revoke all on function job_cost_calc(uuid) from public, anon, authenticated;

-- ═══ For the job card page ═══
create or replace function job_costing(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare full_view boolean := can_edit_margin();
begin
  if not (full_view or can_enter_job_cost(p_project)) then raise exception 'Job costing is for the CEO and managers.'; end if;
  return jsonb_build_object(
    'full', full_view,
    'can_enter', can_enter_job_cost(p_project),
    'summary', case when full_view then job_cost_calc(p_project) end,
    'lines', coalesce((select jsonb_agg(to_jsonb(c) order by c.cost_date desc, c.created_at desc) from job_costs c
                        where c.project_id = p_project and (full_view or c.entered_by = auth.uid())), '[]'::jsonb),
    'labour_people', case when full_view then coalesce((
       select jsonb_agg(jsonb_build_object('name', pr.full_name, 'hours', x.h, 'days', x.d) order by x.h desc)
         from (select employee_id, round(sum(total_hours), 1) h, count(distinct date) d from attendance
                where project_id = p_project and total_hours > 0 group by employee_id) x
         join profiles pr on pr.id = x.employee_id), '[]'::jsonb) end);
end;$$;

create or replace function add_job_cost(p_project uuid, p_category text, p_description text, p_qty numeric, p_unit text,
                                        p_rate numeric, p_date date, p_vendor text, p_bill text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_status text; today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if not can_enter_job_cost(p_project) then raise exception 'Only the CEO, managers, Project Managers or the job''s admin officer enter costs.'; end if;
  select status into v_status from projects where id = p_project;
  if v_status is null then raise exception 'Job card not found.'; end if;
  if v_status = 'cancelled' then raise exception 'This job card is cancelled.'; end if;
  if p_category not in ('material', 'labour', 'transport', 'subcontract', 'liaison', 'other') then raise exception 'Choose the kind of cost.'; end if;
  if coalesce(length(btrim(p_description)), 0) < 3 then raise exception 'Say what the cost is for.'; end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter the quantity.'; end if;
  if p_rate is null or p_rate < 0 then raise exception 'Enter the rate (before GST).'; end if;
  if p_date is null or p_date > today then raise exception 'Choose the date of the cost (not in the future).'; end if;
  if p_qty * p_rate > 10000000 then raise exception 'That is more than ₹1 crore on one line; check the amount.'; end if;
  insert into job_costs (project_id, category, description, qty, unit, rate, amount, cost_date, vendor, bill_ref, entered_by, entered_by_name)
    values (p_project, p_category, left(btrim(p_description), 200), p_qty, nullif(left(btrim(coalesce(p_unit, '')), 20), ''),
            p_rate, round(p_qty * p_rate, 2), p_date, nullif(left(btrim(coalesce(p_vendor, '')), 120), ''),
            nullif(left(btrim(coalesce(p_bill, '')), 60), ''), auth.uid(), my_name())
    returning id into v_id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'job_cost_added', 'projects', p_project::text,
            initcap(p_category) || ' ₹' || round(p_qty * p_rate) || ': ' || left(btrim(p_description), 80));
  return v_id;
end;$$;

create or replace function void_job_cost(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare c job_costs;
begin
  select * into c from job_costs where id = p_id for update;
  if not found then raise exception 'Cost line not found.'; end if;
  if not (can_edit_margin() or (coalesce(c.entered_by = auth.uid(), false) and can_enter_job_cost(c.project_id))) then
    raise exception 'Only the person who entered it, or the CEO, can void a cost line.';
  end if;
  if c.voided_at is not null then raise exception 'It is already voided.'; end if;
  if coalesce(length(btrim(p_reason)), 0) < 5 then raise exception 'Say why it is voided.'; end if;
  update job_costs set voided_at = now(), voided_by_name = my_name(), void_reason = left(btrim(p_reason), 200) where id = p_id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'job_cost_voided', 'projects', c.project_id::text,
            'Voided ₹' || round(c.amount) || ' (' || c.description || '): ' || left(btrim(p_reason), 80));
end;$$;

create or replace function set_job_budget(p_project uuid, p_amount numeric, p_note text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO sets a job budget by hand.'; end if;
  if p_amount is not null and p_amount < 0 then raise exception 'The budget cannot be negative.'; end if;
  if p_amount is not null and coalesce(length(btrim(p_note)), 0) < 5 then raise exception 'Say why the budget is set by hand.'; end if;
  update projects set cost_budget = p_amount, cost_budget_note = case when p_amount is null then null else left(btrim(p_note), 200) end
   where id = p_project;
  if not found then raise exception 'Job card not found.'; end if;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'job_budget_set', 'projects', p_project::text,
            case when p_amount is null then 'Budget back to the quotation costing' else 'Budget set to ₹' || round(p_amount) || ': ' || left(btrim(p_note), 80) end);
end;$$;

-- ═══ Company view ═══
create or replace function job_costing_overview(p_scope text default 'active')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare rows jsonb;
begin
  if not can_edit_margin() then raise exception 'Job costing is for the CEO and staff with margin access.'; end if;
  select coalesce(jsonb_agg(job_cost_calc(p.id) order by p.start_date desc nulls last), '[]'::jsonb) into rows
    from projects p
   where p.status <> 'cancelled'
     and case p_scope
           when 'active' then p.status in ('planning', 'in_progress', 'on_hold')
           when 'completed' then p.status = 'completed'
           else true end;
  return jsonb_build_object(
    'rows', rows,
    'totals', (select jsonb_build_object(
        'jobs', count(*),
        'revenue', round(coalesce(sum((r->>'revenue')::numeric), 0)),
        'bac', round(coalesce(sum((r->>'bac')::numeric), 0)),
        'ac', round(coalesce(sum((r->>'ac')::numeric), 0)),
        'ev', round(coalesce(sum((r->>'ev')::numeric), 0)),
        'pv', round(coalesce(sum((r->>'pv')::numeric), 0)),
        'eac', round(coalesce(sum((r->>'eac')::numeric), 0)),
        'cpi', case when sum((r->>'ac')::numeric) > 0 then round(sum((r->>'ev')::numeric) / sum((r->>'ac')::numeric), 2) end,
        'spi', case when sum((r->>'pv')::numeric) > 0 then round(sum((r->>'ev')::numeric) / sum((r->>'pv')::numeric), 2) end,
        'planned_margin', round(coalesce(sum((r->>'planned_margin')::numeric), 0)),
        'forecast_margin', round(coalesce(sum((r->>'forecast_margin')::numeric), 0)),
        'estimated_budgets', count(*) filter (where r->>'bac_source' = 'estimate'),
        'no_costs', count(*) filter (where r->>'flag' = 'no_costs'),
        'over_budget', count(*) filter (where r->>'flag' in ('over_budget', 'loss')),
        'behind', count(*) filter (where r->>'flag' = 'behind'))
      from jsonb_array_elements(rows) r),
    'by_category', (select coalesce(jsonb_object_agg(category, amt), '{}'::jsonb) from (
        select c.category, round(sum(c.amount)) amt from job_costs c join projects p on p.id = c.project_id
         where c.voided_at is null and p.status <> 'cancelled'
           and case p_scope when 'active' then p.status in ('planning', 'in_progress', 'on_hold')
                            when 'completed' then p.status = 'completed' else true end
         group by 1) x),
    'settings', job_cost_cfg());
end;$$;

create or replace function set_job_costing_settings(p_data jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare d jsonb := coalesce(p_data, '{}'::jsonb) - array['weights'];
        w jsonb := p_data->'weights';
begin
  if not is_admin() then raise exception 'Only the CEO changes the job-costing settings.'; end if;
  if (d ? 'labour_rate_hour') and not ((d->>'labour_rate_hour')::numeric between 0 and 5000) then raise exception 'Labour rate: ₹0–5,000 an hour.'; end if;
  if (d ? 'target_margin_pct') and not ((d->>'target_margin_pct')::numeric between 0 and 80) then raise exception 'Target margin: 0–80%%.'; end if;
  if (d ? 'cpi_warn') and not ((d->>'cpi_warn')::numeric between 0.5 and 1.2) then raise exception 'CPI warning: 0.5–1.2.'; end if;
  if (d ? 'spi_warn') and not ((d->>'spi_warn')::numeric between 0.5 and 1.2) then raise exception 'SPI warning: 0.5–1.2.'; end if;
  d := (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(d) e(k, v)
         where k in ('labour_rate_hour', 'target_margin_pct', 'cpi_warn', 'spi_warn', 'gst_effective_pct'));
  if w is not null then
    if jsonb_typeof(w) <> 'object' or exists (select 1 from jsonb_each(w) e where jsonb_typeof(e.value) <> 'number' or (e.value)::numeric < 0 or (e.value)::numeric > 100) then
      raise exception 'Each milestone weight is a number from 0 to 100.';
    end if;
    d := d || jsonb_build_object('weights', w);
  end if;
  update business_settings set data = data || d, updated_by = auth.uid(), updated_at = now() where key = 'job_costing';
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'job_costing_settings', 'business_settings', 'job_costing', left(d::text, 300));
end;$$;

create or replace function set_labour_rate(p_employee uuid, p_rate numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO sets labour rates.'; end if;
  if p_rate < 0 or p_rate > 5000 then raise exception 'Labour rate: ₹0–5,000 an hour.'; end if;
  insert into labour_rates (employee_id, rate_hour) values (p_employee, p_rate)
    on conflict (employee_id) do update set rate_hour = excluded.rate_hour, updated_at = now();
end;$$;

create or replace function labour_rate_list()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO sees labour rates.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'designation', p.designation,
                                                     'rate', r.rate_hour) order by p.full_name)
                     from profiles p left join labour_rates r on r.employee_id = p.id
                    where p.status = 'active' and p.role <> 'admin'), '[]'::jsonb);
end;$$;

revoke all on function job_costing(uuid), add_job_cost(uuid, text, text, numeric, text, numeric, date, text, text),
  void_job_cost(uuid, text), set_job_budget(uuid, numeric, text), job_costing_overview(text),
  set_job_costing_settings(jsonb), set_labour_rate(uuid, numeric), labour_rate_list() from public, anon;
grant execute on function job_costing(uuid), add_job_cost(uuid, text, text, numeric, text, numeric, date, text, text),
  void_job_cost(uuid, text), set_job_budget(uuid, numeric, text), job_costing_overview(text),
  set_job_costing_settings(jsonb), set_labour_rate(uuid, numeric), labour_rate_list() to authenticated;

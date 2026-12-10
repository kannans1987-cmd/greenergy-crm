-- ═══════════════════════════════════════════════════════════════
-- project_invoice_v1.sql
-- Project tax invoices, 10 Dec 2026: for the office's own accounts and the monthly GST return
-- (no e-invoice portal, no IRN).
--   · The CEO / admin manager raises one tax invoice per finished project (domestic or commercial),
--     once the "Commissioning certificate issued" milestone is done (or the project is Completed).
--   · The grand total is GST-inclusive (the order value the customer pays). GST is worked back out of it,
--     70:30 for a solar power generating system supplied and installed:
--        goods    70%  @ 5%  →  GST = Total × 70% ÷ 1.05 × 5%
--        services 30%  @ 18% →  GST = Total × 30% ÷ 1.18 × 18%
--        taxable  = Total − both GST amounts
--     Share and rates are kept on each invoice (Business rules → Project invoices sets them).
--   · Customer with a GSTIN = B2B; without = B2C. Place of supply = the site's state:
--     same state as the company → CGST + SGST, otherwise IGST.
--   · Numbers continue the company's own series: Business rules → Project invoices sets the format
--     ({FY} = 2026-27, {FY2} = 26-27, {N} = the running number) and the next number. A GST invoice number
--     is at most 16 characters (letters, digits, / and -). The series restarts each financial year.
--   · An issued invoice cannot be edited. A wrong one is cancelled with a reason (its number stays used and
--     shows as cancelled in the monthly register) and a new one is raised.
-- Needs workflow_v2.sql, growth_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

insert into business_settings (key, data) values
  ('invoice', '{"format": "GSS/{FY2}/{N}", "digits": 4, "goods_share_pct": 70, "goods_gst_pct": 5, "service_gst_pct": 18,
                "hsn_goods": "8541", "sac_service": "9954", "terms": "Goods once sold will not be taken back. Warranty as per the manufacturer''s terms."}')
on conflict (key) do nothing;

create table if not exists project_invoices (
  id               uuid primary key default gen_random_uuid(),
  invoice_number   text not null unique,
  fy               text not null,
  seq              integer not null,
  invoice_date     date not null,
  project_id       uuid not null references projects(id),
  category         text not null check (category in ('domestic', 'commercial')),
  customer_name    text not null,
  customer_address text,
  customer_mobile  text,
  customer_gstin   text,
  place_state      text not null,
  place_code       text not null,
  intra_state      boolean not null,
  description      text not null,
  capacity_kw      numeric,
  grand_total      numeric(14,2) not null check (grand_total > 0),
  goods_share_pct  numeric not null,
  goods_gst_pct    numeric not null,
  service_gst_pct  numeric not null,
  goods_taxable    numeric(14,2) not null,
  goods_gst        numeric(14,2) not null,
  service_taxable  numeric(14,2) not null,
  service_gst      numeric(14,2) not null,
  hsn_goods        text,
  sac_service      text,
  received_before  numeric(14,2) not null default 0,
  seller           jsonb not null default '{}',     -- company details as printed on the day
  status           text not null default 'issued' check (status in ('issued', 'cancelled')),
  cancel_reason    text,
  cancelled_at     timestamptz,
  cancelled_by     uuid references profiles(id),
  created_by       uuid references profiles(id),
  created_at       timestamptz not null default now(),
  unique (fy, seq)
);
create index if not exists project_invoices_date on project_invoices (invoice_date);
create unique index if not exists project_invoices_one_live on project_invoices (project_id) where status = 'issued';
alter table project_invoices enable row level security;
drop policy if exists "managers_read_project_invoices" on project_invoices;
create policy "managers_read_project_invoices" on project_invoices for select using (is_manager());
-- no insert / update / delete policies: only the functions below write

-- GST state codes for the states this business works in (and neighbours)
create or replace function gst_state_code(p_state text)
returns text language sql immutable as $$
  select case lower(regexp_replace(coalesce(p_state, ''), '[^a-zA-Z]', '', 'g'))
    when 'puducherry' then '34' when 'pondicherry' then '34' when 'tamilnadu' then '33' when 'karnataka' then '29'
    when 'kerala' then '32' when 'andhrapradesh' then '37' when 'telangana' then '36' else null end;
$$;

-- "GSS/{FY2}/{N}" + 2026-27 + 7 → GSS/26-27/0007
create or replace function invoice_number_format(p_format text, p_fy text, p_n integer, p_digits integer)
returns text language sql immutable as $$
  select replace(replace(replace(coalesce(nullif(trim(p_format), ''), 'GSS/{FY2}/{N}'),
           '{FY2}', right(split_part(p_fy, '-', 1), 2) || '-' || split_part(p_fy, '-', 2)),
           '{FY}', p_fy),
           '{N}', lpad(p_n::text, greatest(1, least(coalesce(p_digits, 4), 8)), '0'));
$$;

create or replace function invoice_number_problem(p_number text)
returns text language sql immutable as $$
  select case
    when length(p_number) > 16 then 'An invoice number can have at most 16 characters ("' || p_number || '" has ' || length(p_number) || '). Shorten the format in Business rules → Project invoices.'
    when p_number !~ '^[A-Za-z0-9/-]+$' then 'An invoice number may contain only letters, digits, / and - ("' || p_number || '").'
    when p_number ~ '^[0/-]' then 'An invoice number cannot start with 0, / or -.'
    else null end;
$$;

-- The CEO continues their own series: the next number for this financial year (or a later one)
create or replace function set_invoice_next_number(p_next integer, p_fy text default null)
returns text language plpgsql security definer set search_path = public as $$
declare v_fy text := coalesce(nullif(p_fy, ''), fy_label((now() at time zone 'Asia/Kolkata')::date)); used integer; s jsonb := setting('invoice'); num text;
begin
  if not is_admin() then raise exception 'Only the CEO can set the invoice number.'; end if;
  if v_fy !~ '^\d{4}-\d{2}$' then raise exception 'Financial year looks like 2026-27.'; end if;
  if p_next is null or p_next < 1 or p_next > 99999999 then raise exception 'Enter the next invoice number, e.g. 58.'; end if;
  select max(seq) into used from project_invoices where fy = v_fy;
  if used is not null and p_next <= used then
    raise exception 'Invoice % of % is already issued in the CRM: the next number must be % or more.', used, v_fy, used + 1;
  end if;
  num := invoice_number_format(s ->> 'format', v_fy, p_next, (s ->> 'digits')::int);
  if invoice_number_problem(num) is not null then raise exception '%', invoice_number_problem(num); end if;
  insert into doc_counters (prefix, fy, last) values ('PINV', v_fy, p_next - 1)
  on conflict (prefix, fy) do update set last = p_next - 1;
  insert into audit_log (action_by, action_type, target_entity, description)
    values (auth.uid(), 'invoice_series_set', 'project_invoices', 'Next project invoice for ' || v_fy || ': ' || num);
  return num;
end;$$;

-- What the next invoice number will be (shown in Business rules and before raising)
create or replace function next_invoice_number_preview(p_date date default null)
returns text language sql stable security definer set search_path = public as $$
  select invoice_number_format(setting('invoice') ->> 'format', fy_label(coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date)),
           coalesce((select last from doc_counters where prefix = 'PINV' and fy = fy_label(coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date))), 0) + 1,
           (setting('invoice') ->> 'digits')::int)
  where is_manager();
$$;

create or replace function raise_project_invoice(
  p_project uuid, p_date date, p_total numeric, p_name text, p_address text, p_gstin text default null,
  p_category text default null, p_description text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p projects%rowtype; s jsonb := setting('invoice'); co jsonb := setting('company');
  today date := (now() at time zone 'Asia/Kolkata')::date;
  v_fy text; v_n integer; num text; v_id uuid; last_date date;
  share numeric; gr numeric; sr numeric; t numeric; gv numeric; gg numeric; sg numeric;
  pos_state text; pos_code text; co_code text; gstin text := upper(nullif(regexp_replace(coalesce(p_gstin, ''), '\s', '', 'g'), ''));
  cat text; got numeric;
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager raises invoices.'; end if;
  select * into p from projects where id = p_project for update;
  if not found then raise exception 'Project not found.'; end if;
  if p.status = 'cancelled' then raise exception 'This project is cancelled.'; end if;
  if p.status <> 'completed' and not exists (select 1 from project_stage_history where project_id = p_project
       and stage_code = 'commissioning' and status = 'completed') then
    raise exception 'Raise the invoice after commissioning: mark the milestone "Commissioning certificate issued" Done first.';
  end if;
  if exists (select 1 from project_invoices where project_id = p_project and status = 'issued') then
    raise exception 'This project already has an invoice. Cancel it first to raise a corrected one.';
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter the customer name for the invoice.'; end if;
  if coalesce(trim(p_address), '') = '' then raise exception 'Enter the billing address.'; end if;
  if p_date is null or p_date > today then raise exception 'The invoice date cannot be in the future.'; end if;
  if p_date < today - 45 then raise exception 'The invoice date can be at most 45 days back.'; end if;
  t := round(coalesce(p_total, 0), 2);
  if t <= 0 then raise exception 'Enter the invoice total (including GST).'; end if;
  if gstin is not null and gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'The GSTIN "%" is not valid (15 characters, e.g. 34ABCDE1234F1Z5).', gstin;
  end if;

  v_fy := fy_label(p_date);
  select max(invoice_date) into last_date from project_invoices where fy = v_fy;
  if last_date is not null and p_date < last_date then
    raise exception 'The last invoice is dated %: invoice numbers and dates must go forward together. Use % or later.',
      to_char(last_date, 'DD Mon YYYY'), to_char(last_date, 'DD Mon YYYY');
  end if;

  share := coalesce((s ->> 'goods_share_pct')::numeric, 70);
  gr := coalesce((s ->> 'goods_gst_pct')::numeric, 5);
  sr := coalesce((s ->> 'service_gst_pct')::numeric, 18);
  if share < 0 or share > 100 or gr < 0 or sr < 0 then raise exception 'Check the GST share and rates in Business rules.'; end if;
  gv := round(t * share / 100, 2);
  gg := round(gv / (1 + gr / 100) * gr / 100, 2);
  sg := round((t - gv) / (1 + sr / 100) * sr / 100, 2);

  pos_state := case p.region when 'tamilnadu' then 'Tamil Nadu' when 'puducherry' then 'Puducherry' else coalesce(nullif(co ->> 'state', ''), 'Puducherry') end;
  pos_code := gst_state_code(pos_state);
  co_code := coalesce(gst_state_code(co ->> 'state'), left(nullif(co ->> 'gstin', ''), 2), '34');
  cat := coalesce(nullif(p_category, ''), case when p.project_type = 'residential' then 'domestic' when p.project_type is null then 'domestic' else 'commercial' end);
  if cat not in ('domestic', 'commercial') then raise exception 'Category is domestic or commercial.'; end if;
  select coalesce(sum(amount_received), 0) into got from project_payments where project_id = p_project;

  -- the number, last: the counter row lock keeps the series gap-free
  insert into doc_counters (prefix, fy, last) values ('PINV', v_fy, 1)
  on conflict (prefix, fy) do update set last = doc_counters.last + 1
  returning last into v_n;
  num := invoice_number_format(s ->> 'format', v_fy, v_n, (s ->> 'digits')::int);
  if invoice_number_problem(num) is not null then raise exception '%', invoice_number_problem(num); end if;
  if exists (select 1 from project_invoices where invoice_number = num) then
    raise exception 'Invoice number % is already used. Set the next number in Business rules → Project invoices.', num;
  end if;

  insert into project_invoices (invoice_number, fy, seq, invoice_date, project_id, category, customer_name, customer_address,
      customer_mobile, customer_gstin, place_state, place_code, intra_state, description, capacity_kw, grand_total,
      goods_share_pct, goods_gst_pct, service_gst_pct, goods_taxable, goods_gst, service_taxable, service_gst,
      hsn_goods, sac_service, received_before, seller, created_by)
  values (num, v_fy, v_n, p_date, p_project, cat, trim(p_name), trim(p_address), p.customer_mobile, gstin, pos_state, pos_code,
      pos_code = co_code,
      coalesce(nullif(trim(p_description), ''), 'Design, supply, installation, testing and commissioning of '
        || coalesce(trim(to_char(p.capacity_kwp, 'FM999990.99')) || ' kWp ', '') || 'grid-connected solar power generating system'
        || coalesce(' (job ' || p.job_number || ')', '')),
      p.capacity_kwp, t, share, gr, sr, gv - gg, gg, (t - gv) - sg, sg,
      nullif(s ->> 'hsn_goods', ''), nullif(s ->> 'sac_service', ''), least(got, t), co, auth.uid())
  returning id into v_id;

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'project_invoice_issued', 'project_invoices', v_id, num || ' · ' || trim(p_name) || ' · ₹' || t);
  return jsonb_build_object('id', v_id, 'invoice_number', num);
end;$$;

create or replace function cancel_project_invoice(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare i project_invoices%rowtype;
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager cancels invoices.'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why the invoice is cancelled.'; end if;
  select * into i from project_invoices where id = p_id for update;
  if not found then raise exception 'Invoice not found.'; end if;
  if i.status = 'cancelled' then raise exception 'Already cancelled.'; end if;
  update project_invoices set status = 'cancelled', cancel_reason = left(trim(p_reason), 300), cancelled_at = now(), cancelled_by = auth.uid()
   where id = p_id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'project_invoice_cancelled', 'project_invoices', p_id, i.invoice_number || ': ' || trim(p_reason));
end;$$;

revoke all on function set_invoice_next_number(integer, text), next_invoice_number_preview(date),
  raise_project_invoice(uuid, date, numeric, text, text, text, text, text), cancel_project_invoice(uuid, text) from public, anon;
grant execute on function set_invoice_next_number(integer, text), next_invoice_number_preview(date),
  raise_project_invoice(uuid, date, numeric, text, text, text, text, text), cancel_project_invoice(uuid, text) to authenticated;

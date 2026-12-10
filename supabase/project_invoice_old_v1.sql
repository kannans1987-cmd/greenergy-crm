-- ═══════════════════════════════════════════════════════════════
-- project_invoice_old_v1.sql
-- Invoices for projects without a proper job card, and old invoices, 10 Dec 2026.
--   · A new CRM invoice can be raised for a project that has no numbered job card (started before the CRM),
--     when the CEO / admin manager confirms the system is already installed and commissioned.
--   · An invoice already issued outside the CRM (paper, Tally, Excel) can be recorded with its ORIGINAL number
--     and date (from 1 Jul 2017), for any project or for a customer not in the CRM. It shows in the monthly
--     register of its own month. The goods GST rate is suggested from the date:
--        up to 30 Sep 2021: 5% · 1 Oct 2021 – 21 Sep 2025: 12% · from 22 Sep 2025: 5% (services 18% throughout)
--     and the GST amounts can be entered exactly as printed on the old invoice.
--   · An old invoice that matches the current number format (e.g. GSS/26-27/0057) moves the CRM series on,
--     so the next CRM invoice never repeats it.
--   · A recorded invoice typed in wrongly is deleted by the CEO (with a reason, kept in the audit log) and
--     entered again. CRM invoices are still only cancelled, never deleted.
-- Needs project_invoice_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table project_invoices add column if not exists source text not null default 'crm';
alter table project_invoices drop constraint if exists project_invoices_source_check;
alter table project_invoices add constraint project_invoices_source_check check (source in ('crm', 'recorded'));
alter table project_invoices alter column project_id drop not null;
alter table project_invoices alter column seq drop not null;
alter table project_invoices drop constraint if exists project_invoices_fy_seq_key;
create unique index if not exists project_invoices_fy_seq on project_invoices (fy, seq) where seq is not null;
drop index if exists project_invoices_one_live;
create unique index if not exists project_invoices_one_live_crm on project_invoices (project_id) where status = 'issued' and source = 'crm';

create or replace function gst_state_name(p_code text)
returns text language sql immutable as $$
  select case p_code when '34' then 'Puducherry' when '33' then 'Tamil Nadu' when '29' then 'Karnataka' when '32' then 'Kerala'
    when '37' then 'Andhra Pradesh' when '36' then 'Telangana' else null end;
$$;

-- GST on the goods part of a solar power generating system on a given date
create or replace function solar_goods_gst_on(p_date date)
returns numeric language sql immutable as $$
  select case when p_date < date '2021-10-01' then 5 when p_date < date '2025-09-22' then 12 else 5 end::numeric;
$$;

-- ═══ New CRM invoice: also for a project without a job card, when confirmed as commissioned ═══
drop function if exists raise_project_invoice(uuid, date, numeric, text, text, text, text, text);
create or replace function raise_project_invoice(
  p_project uuid, p_date date, p_total numeric, p_name text, p_address text, p_gstin text default null,
  p_category text default null, p_description text default null, p_confirm_done boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p projects%rowtype; s jsonb := setting('invoice'); co jsonb := setting('company');
  today date := (now() at time zone 'Asia/Kolkata')::date;
  v_fy text; v_n integer; num text; v_id uuid; last_date date; other text;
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
    if p.job_number is null and not coalesce(p_confirm_done, false) then
      raise exception 'This project has no job card: confirm that the system is already installed and commissioned.';
    elsif p.job_number is not null then
      raise exception 'Raise the invoice after commissioning: mark the milestone "Commissioning certificate issued" Done first.';
    end if;
  end if;
  select invoice_number into other from project_invoices where project_id = p_project and status = 'issued' limit 1;
  if other is not null then
    raise exception 'This project already has an invoice (%). Cancel it (or delete a wrongly recorded old invoice) first.', other;
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter the customer name for the invoice.'; end if;
  if coalesce(trim(p_address), '') = '' then raise exception 'Enter the billing address.'; end if;
  if p_date is null or p_date > today then raise exception 'The invoice date cannot be in the future.'; end if;
  if p_date < today - 45 then raise exception 'A new invoice can be dated at most 45 days back. For an invoice issued earlier, use "Record an old invoice" with its original number.'; end if;
  t := round(coalesce(p_total, 0), 2);
  if t <= 0 then raise exception 'Enter the invoice total (including GST).'; end if;
  if gstin is not null and gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'The GSTIN "%" is not valid (15 characters, e.g. 34ABCDE1234F1Z5).', gstin;
  end if;

  v_fy := fy_label(p_date);
  select max(invoice_date) into last_date from project_invoices where fy = v_fy and source = 'crm';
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
      hsn_goods, sac_service, received_before, seller, created_by, source)
  values (num, v_fy, v_n, p_date, p_project, cat, trim(p_name), trim(p_address), p.customer_mobile, gstin, pos_state, pos_code,
      pos_code = co_code,
      coalesce(nullif(trim(p_description), ''), 'Design, supply, installation, testing and commissioning of '
        || coalesce(trim(to_char(p.capacity_kwp, 'FM999990.99')) || ' kWp ', '') || 'grid-connected solar power generating system'
        || coalesce(' (job ' || p.job_number || ')', '')),
      p.capacity_kwp, t, share, gr, sr, gv - gg, gg, (t - gv) - sg, sg,
      nullif(s ->> 'hsn_goods', ''), nullif(s ->> 'sac_service', ''), least(got, t), co, auth.uid(), 'crm')
  returning id into v_id;

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'project_invoice_issued', 'project_invoices', v_id,
            num || ' · ' || trim(p_name) || ' · ₹' || t || case when p.job_number is null then ' · no job card, confirmed commissioned' else '' end);
  return jsonb_build_object('id', v_id, 'invoice_number', num);
end;$$;

-- ═══ Record an invoice issued before / outside the CRM ═══
create or replace function record_past_invoice(
  p_number text, p_date date, p_total numeric, p_name text, p_address text,
  p_project uuid default null, p_gstin text default null, p_place_code text default null, p_category text default null,
  p_description text default null, p_capacity numeric default null, p_mobile text default null,
  p_share numeric default null, p_goods_pct numeric default null, p_service_pct numeric default null,
  p_goods_gst numeric default null, p_service_gst numeric default null, p_received numeric default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  p projects%rowtype; s jsonb := setting('invoice'); co jsonb := setting('company');
  today date := (now() at time zone 'Asia/Kolkata')::date;
  num text := upper(regexp_replace(trim(coalesce(p_number, '')), '\s+', '', 'g'));
  v_fy text; v_n integer; v_id uuid; t numeric; gv numeric; gg numeric; sg numeric;
  share numeric; gr numeric; sr numeric; pos_code text; co_code text; cat text;
  gstin text := upper(nullif(regexp_replace(coalesce(p_gstin, ''), '\s', '', 'g'), ''));
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager records invoices.'; end if;
  if num = '' then raise exception 'Enter the invoice number exactly as on the old invoice.'; end if;
  if length(num) > 30 or num !~ '^[A-Z0-9/-]+$' then raise exception 'The invoice number may contain only letters, digits, / and - (up to 30).'; end if;
  if exists (select 1 from project_invoices where upper(invoice_number) = num) then
    raise exception 'Invoice % is already in the CRM.', num;
  end if;
  if p_date is null or p_date > today then raise exception 'The invoice date cannot be in the future.'; end if;
  if p_date < date '2017-07-01' then raise exception 'GST invoices start from 1 Jul 2017.'; end if;
  if p_project is not null then
    select * into p from projects where id = p_project;
    if not found then raise exception 'Project not found.'; end if;
  end if;
  if coalesce(trim(coalesce(nullif(trim(p_name), ''), p.customer_name)), '') = '' then raise exception 'Enter the customer name as on the invoice.'; end if;
  if coalesce(trim(coalesce(nullif(trim(p_address), ''), p.site_address)), '') = '' then raise exception 'Enter the billing address.'; end if;
  t := round(coalesce(p_total, 0), 2);
  if t <= 0 then raise exception 'Enter the invoice total (including GST).'; end if;
  if gstin is not null and gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then
    raise exception 'The GSTIN "%" is not valid (15 characters, e.g. 34ABCDE1234F1Z5).', gstin;
  end if;

  share := coalesce(p_share, (s ->> 'goods_share_pct')::numeric, 70);
  gr := coalesce(p_goods_pct, solar_goods_gst_on(p_date));
  sr := coalesce(p_service_pct, 18);
  if share < 0 or share > 100 or gr < 0 or gr > 28 or sr < 0 or sr > 28 then raise exception 'Check the goods share and GST rates.'; end if;
  gv := round(t * share / 100, 2);
  gg := round(coalesce(p_goods_gst, gv / (1 + gr / 100) * gr / 100), 2);
  sg := round(coalesce(p_service_gst, (t - gv) / (1 + sr / 100) * sr / 100), 2);
  if gg < 0 or sg < 0 or gg > gv or sg > t - gv then raise exception 'The GST amounts do not fit the total. Check them against the old invoice.'; end if;

  pos_code := coalesce(nullif(p_place_code, ''),
                       case p.region when 'tamilnadu' then '33' when 'puducherry' then '34' else null end,
                       gst_state_code(co ->> 'state'), '34');
  if gst_state_name(pos_code) is null then raise exception 'Choose the place of supply.'; end if;
  co_code := coalesce(gst_state_code(co ->> 'state'), left(nullif(co ->> 'gstin', ''), 2), '34');
  cat := coalesce(nullif(p_category, ''), case when p.project_type is null or p.project_type = 'residential' then 'domestic' else 'commercial' end);
  if cat not in ('domestic', 'commercial') then raise exception 'Category is domestic or commercial.'; end if;

  -- In the CRM's own series? Then keep its number and move the series on past it
  v_fy := fy_label(p_date);
  v_n := nullif(substring(num from '(\d+)$'), '')::int;
  if v_n is not null and invoice_number_format(s ->> 'format', v_fy, v_n, (s ->> 'digits')::int) = num then
    insert into doc_counters (prefix, fy, last) values ('PINV', v_fy, v_n)
    on conflict (prefix, fy) do update set last = greatest(doc_counters.last, v_n);
  else
    v_n := null;
  end if;

  insert into project_invoices (invoice_number, fy, seq, invoice_date, project_id, category, customer_name, customer_address,
      customer_mobile, customer_gstin, place_state, place_code, intra_state, description, capacity_kw, grand_total,
      goods_share_pct, goods_gst_pct, service_gst_pct, goods_taxable, goods_gst, service_taxable, service_gst,
      hsn_goods, sac_service, received_before, seller, created_by, source)
  values (num, v_fy, v_n, p_date, p_project, cat,
      trim(coalesce(nullif(trim(p_name), ''), p.customer_name)), trim(coalesce(nullif(trim(p_address), ''), p.site_address)),
      coalesce(nullif(trim(p_mobile), ''), p.customer_mobile), gstin, gst_state_name(pos_code), pos_code, pos_code = co_code,
      coalesce(nullif(trim(p_description), ''), 'Supply, installation and commissioning of '
        || coalesce(trim(to_char(coalesce(p_capacity, p.capacity_kwp), 'FM999990.99')) || ' kWp ', '') || 'solar power generating system'),
      coalesce(p_capacity, p.capacity_kwp), t, share, gr, sr, gv - gg, gg, (t - gv) - sg, sg,
      nullif(s ->> 'hsn_goods', ''), nullif(s ->> 'sac_service', ''), least(greatest(coalesce(p_received, 0), 0), t), co, auth.uid(), 'recorded')
  returning id into v_id;

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'project_invoice_recorded', 'project_invoices', v_id, num || ' dated ' || to_char(p_date, 'DD Mon YYYY') || ' · ₹' || t);
  return jsonb_build_object('id', v_id, 'invoice_number', num, 'in_series', v_n is not null);
end;$$;

-- A recorded old invoice typed in wrongly: the CEO deletes it and enters it again
create or replace function delete_recorded_invoice(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare i project_invoices%rowtype;
begin
  if not is_admin() then raise exception 'Only the CEO can delete a recorded invoice.'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why the record is deleted.'; end if;
  select * into i from project_invoices where id = p_id for update;
  if not found then raise exception 'Invoice not found.'; end if;
  if i.source <> 'recorded' then raise exception 'An invoice raised in the CRM is cancelled, not deleted.'; end if;
  delete from project_invoices where id = p_id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
    values (auth.uid(), 'project_invoice_record_deleted', 'project_invoices', p_id, i.invoice_number || ': ' || trim(p_reason), to_jsonb(i));
end;$$;

revoke all on function raise_project_invoice(uuid, date, numeric, text, text, text, text, text, boolean),
  record_past_invoice(text, date, numeric, text, text, uuid, text, text, text, text, numeric, text, numeric, numeric, numeric, numeric, numeric, numeric),
  delete_recorded_invoice(uuid, text) from public, anon;
grant execute on function raise_project_invoice(uuid, date, numeric, text, text, text, text, text, boolean),
  record_past_invoice(text, date, numeric, text, text, uuid, text, text, text, text, numeric, text, numeric, numeric, numeric, numeric, numeric, numeric),
  delete_recorded_invoice(uuid, text) to authenticated;

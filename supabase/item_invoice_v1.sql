-- Invoice maker: item-wise GST tax invoices for any buyer (16 Dec 2026)
-- Besides the project invoice (70:30 of a GST-inclusive total), the office can now raise an invoice line by line,
-- in the same company layout: description, HSN/SAC, qty, unit, rate excl. GST and GST % per line.
--   · Same number series as the project invoices (Business rules → Project invoices), same register, same
--     cancel rule: one gap-free series for the GST return.
--   · Buyer: name, address, GSTIN (B2B) or none (B2C), state; place of supply picked separately
--     (same state as the company → CGST + SGST, otherwise IGST). Ship-to, mode of payment, buyer's order no and
--     date, dispatched through, reverse charge, a note under the items.
--   · The grand total is rounded to the rupee (Business rules: invoice.round_off, on by default); the round-off
--     is printed.
--   · Materials list (invoice_items): name, HSN/SAC, unit, rate excl. GST, GST %; picking an item fills the line.
--     Import by pasting rows from Excel, or a CSV file.
--   · Who: the CEO, admin managers and staff ticked "Invoices" in User Management (can_invoice()).
-- Needs project_invoice_v1.sql, project_invoice_old_v1.sql, project_invoice_format_v1.sql, invoice_access_v1.sql.
-- Safe to run more than once.

alter table project_invoices add column if not exists kind           text not null default 'project';
alter table project_invoices drop constraint if exists project_invoices_kind_check;
alter table project_invoices add constraint project_invoices_kind_check check (kind in ('project', 'items'));
alter table project_invoices add column if not exists lines          jsonb not null default '[]';   -- [{d, hsn, qty, unit, rate, gst, taxable, tax}]
alter table project_invoices add column if not exists note           text;
alter table project_invoices add column if not exists order_date     date;
alter table project_invoices add column if not exists reverse_charge boolean not null default false;
alter table project_invoices add column if not exists round_off      numeric(8,2) not null default 0;
alter table project_invoices add column if not exists bill_state     text;
alter table project_invoices add column if not exists bill_code      text;

update business_settings set data = data || '{"round_off": true}' where key = 'invoice' and not (data ? 'round_off');

-- ═══ Materials list ═══
create table if not exists invoice_items (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (length(trim(name)) between 1 and 160),
  hsn        text,
  unit       text not null default 'Nos',
  rate       numeric(14,2) check (rate is null or rate >= 0),
  gst_pct    numeric(5,2) not null default 18,
  updated_by uuid references profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
create unique index if not exists invoice_items_name on invoice_items (lower(trim(name)));
alter table invoice_items enable row level security;
drop policy if exists "Invoice staff read items" on invoice_items;
drop policy if exists "Invoice staff add items" on invoice_items;
drop policy if exists "Invoice staff change items" on invoice_items;
drop policy if exists "Invoice staff remove items" on invoice_items;
create policy "Invoice staff read items"   on invoice_items for select to authenticated using (can_invoice());
create policy "Invoice staff add items"    on invoice_items for insert to authenticated with check (can_invoice());
create policy "Invoice staff change items" on invoice_items for update to authenticated using (can_invoice()) with check (can_invoice());
create policy "Invoice staff remove items" on invoice_items for delete to authenticated using (can_invoice());

-- GST slabs in use (incl. 40% from 22 Sep 2025, and the special 0.25 / 1.5 / 3 / 7.5 rates)
create or replace function gst_rate_ok(p numeric)
returns boolean language sql immutable as $$
  select p in (0, 0.1, 0.25, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40);
$$;

create or replace function invoice_item_check()
returns trigger language plpgsql as $$
begin
  new.name := trim(new.name);
  new.hsn := nullif(regexp_replace(coalesce(new.hsn, ''), '\s', '', 'g'), '');
  new.unit := coalesce(nullif(trim(new.unit), ''), 'Nos');
  if new.hsn is not null and new.hsn !~ '^[0-9]{4,8}$' then raise exception 'HSN/SAC "%" should be 4 to 8 digits.', new.hsn; end if;
  if not gst_rate_ok(new.gst_pct) then raise exception 'GST % is not a GST rate (use 0, 5, 12, 18, 28 or 40).', new.gst_pct; end if;
  new.updated_by := auth.uid(); new.updated_at := now();
  return new;
end;$$;
drop trigger if exists trg_invoice_item_check on invoice_items;
create trigger trg_invoice_item_check before insert or update on invoice_items for each row execute function invoice_item_check();

-- ═══ GST state codes (all states and UTs) ═══
create or replace function gst_state_name(p_code text)
returns text language sql immutable as $$
  select case p_code
    when '01' then 'Jammu and Kashmir' when '02' then 'Himachal Pradesh' when '03' then 'Punjab' when '04' then 'Chandigarh'
    when '05' then 'Uttarakhand' when '06' then 'Haryana' when '07' then 'Delhi' when '08' then 'Rajasthan'
    when '09' then 'Uttar Pradesh' when '10' then 'Bihar' when '11' then 'Sikkim' when '12' then 'Arunachal Pradesh'
    when '13' then 'Nagaland' when '14' then 'Manipur' when '15' then 'Mizoram' when '16' then 'Tripura'
    when '17' then 'Meghalaya' when '18' then 'Assam' when '19' then 'West Bengal' when '20' then 'Jharkhand'
    when '21' then 'Odisha' when '22' then 'Chhattisgarh' when '23' then 'Madhya Pradesh' when '24' then 'Gujarat'
    when '26' then 'Dadra and Nagar Haveli and Daman and Diu' when '27' then 'Maharashtra' when '29' then 'Karnataka'
    when '30' then 'Goa' when '31' then 'Lakshadweep' when '32' then 'Kerala' when '33' then 'Tamil Nadu'
    when '34' then 'Puducherry' when '35' then 'Andaman and Nicobar Islands' when '36' then 'Telangana'
    when '37' then 'Andhra Pradesh' when '38' then 'Ladakh' else null end;
$$;

-- GSTIN check digit (mod 36)
create or replace function gstin_ok(p text)
returns boolean language plpgsql immutable as $$
declare cs text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; s int := 0; v int; i int;
begin
  if p is null or p !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' then return false; end if;
  for i in 1..14 loop
    v := (position(substr(p, i, 1) in cs) - 1) * (case when i % 2 = 1 then 1 else 2 end);
    s := s + v / 36 + v % 36;
  end loop;
  return substr(cs, ((36 - s % 36) % 36) + 1, 1) = substr(p, 15, 1);
end;$$;

-- ═══ Raise an item-wise invoice ═══
-- p: {date, name, address, phone, gstin, bill_code, place_code, ship_name, ship_address, payment_mode, buyer_order_no,
--     order_date, dispatched_through, reverse_charge, note, lines: [{d, hsn, qty, unit, rate, gst}]}
create or replace function raise_item_invoice(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s jsonb := setting('invoice'); co jsonb := setting('company');
  today date := (now() at time zone 'Asia/Kolkata')::date;
  v_date date := nullif(p ->> 'date', '')::date;
  gstin text := upper(nullif(regexp_replace(coalesce(p ->> 'gstin', ''), '\s', '', 'g'), ''));
  bill text; pos text; co_code text; v_fy text; v_n int; num text; v_id uuid; last_date date;
  x jsonb; out jsonb := '[]'; k int := 0; q numeric; r numeric; g numeric; tx numeric; tax numeric; code text; d text;
  sum_tx numeric := 0; sum_tax numeric := 0; gt numeric := 0; gtax numeric := 0; st numeric := 0; stax numeric := 0;
  total numeric; grand numeric; ro numeric; top_goods numeric; top_serv numeric;
begin
  if not can_invoice() then raise exception 'Only the CEO, an admin manager or staff with invoice access raise invoices.'; end if;
  if coalesce(trim(p ->> 'name'), '') = '' then raise exception 'Enter the buyer''s name.'; end if;
  if coalesce(trim(p ->> 'address'), '') = '' then raise exception 'Enter the buyer''s address.'; end if;
  if v_date is null or v_date > today then raise exception 'The invoice date cannot be empty or in the future.'; end if;
  if v_date < today - 45 then raise exception 'A new invoice can be dated at most 45 days back. Record an older invoice with its original number instead.'; end if;
  if gstin is not null and not gstin_ok(gstin) then
    raise exception 'The GSTIN "%" is not valid (format or check digit). Check it, or leave it empty for an unregistered buyer.', gstin;
  end if;
  bill := coalesce(left(gstin, 2), nullif(p ->> 'bill_code', ''));
  if gst_state_name(bill) is null then raise exception 'Pick the buyer''s state.'; end if;
  if gstin is not null and nullif(p ->> 'bill_code', '') is not null and p ->> 'bill_code' <> left(gstin, 2) then
    raise exception 'The buyer''s state (%) does not match the GSTIN, which starts with % (%).', gst_state_name(p ->> 'bill_code'), left(gstin, 2), gst_state_name(left(gstin, 2));
  end if;
  pos := coalesce(nullif(p ->> 'place_code', ''), bill);
  if gst_state_name(pos) is null then raise exception 'Pick the place of supply.'; end if;
  co_code := coalesce(left(nullif(co ->> 'gstin', ''), 2), gst_state_code(co ->> 'state'), '34');

  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then raise exception 'Add at least one item.'; end if;
  for x in select * from jsonb_array_elements(p -> 'lines') loop
    d := trim(coalesce(x ->> 'd', ''));
    continue when d = '' and coalesce(nullif(x ->> 'qty', ''), '0')::numeric = 0;
    k := k + 1;
    if k > 40 then raise exception 'At most 40 items on one invoice.'; end if;
    if d = '' then raise exception 'Item %: enter the description.', k; end if;
    code := nullif(regexp_replace(coalesce(x ->> 'hsn', ''), '\s', '', 'g'), '');
    if code is null or code !~ '^[0-9]{4,8}$' then raise exception 'Item % (%): HSN/SAC should be 4 to 8 digits.', k, left(d, 40); end if;
    q := nullif(x ->> 'qty', '')::numeric; r := nullif(x ->> 'rate', '')::numeric; g := nullif(x ->> 'gst', '')::numeric;
    if q is null or q <= 0 then raise exception 'Item % (%): enter the quantity.', k, left(d, 40); end if;
    if r is null or r < 0 then raise exception 'Item % (%): enter the rate excl. GST.', k, left(d, 40); end if;
    if g is null or not gst_rate_ok(g) then raise exception 'Item % (%): % is not a GST rate.', k, left(d, 40), coalesce(g::text, 'empty'); end if;
    tx := round(q * r, 2); tax := round(tx * g / 100, 2);
    sum_tx := sum_tx + tx; sum_tax := sum_tax + tax;
    if code like '99%' then st := st + tx; stax := stax + tax; top_serv := greatest(coalesce(top_serv, 0), g);
    else gt := gt + tx; gtax := gtax + tax; top_goods := greatest(coalesce(top_goods, 0), g); end if;
    out := out || jsonb_build_array(jsonb_build_object('d', left(d, 160), 'hsn', code, 'qty', q,
             'unit', left(coalesce(nullif(trim(x ->> 'unit'), ''), 'Nos'), 12), 'rate', r, 'gst', g, 'taxable', tx, 'tax', tax));
  end loop;
  if k = 0 then raise exception 'Add at least one item.'; end if;
  total := sum_tx + sum_tax;
  if total <= 0 then raise exception 'The invoice total is zero.'; end if;
  grand := case when coalesce((s ->> 'round_off')::boolean, true) then round(total) else total end;
  ro := grand - total;

  v_fy := fy_label(v_date);
  select max(invoice_date) into last_date from project_invoices where fy = v_fy and source = 'crm';
  if last_date is not null and v_date < last_date then
    raise exception 'The last invoice is dated %: invoice numbers and dates must go forward together. Use % or later.',
      to_char(last_date, 'DD Mon YYYY'), to_char(last_date, 'DD Mon YYYY');
  end if;
  insert into doc_counters (prefix, fy, last) values ('PINV', v_fy, 1)
  on conflict (prefix, fy) do update set last = doc_counters.last + 1
  returning last into v_n;
  num := invoice_number_format(s ->> 'format', v_fy, v_n, (s ->> 'digits')::int);
  if invoice_number_problem(num) is not null then raise exception '%', invoice_number_problem(num); end if;
  if exists (select 1 from project_invoices where upper(invoice_number) = upper(num)) then
    raise exception 'Invoice number % is already used. Set the next number in Business rules → Project invoices.', num;
  end if;

  insert into project_invoices (invoice_number, fy, seq, invoice_date, project_id, category, customer_name, customer_address,
      customer_mobile, customer_gstin, place_state, place_code, intra_state, description, capacity_kw, grand_total,
      goods_share_pct, goods_gst_pct, service_gst_pct, goods_taxable, goods_gst, service_taxable, service_gst,
      hsn_goods, sac_service, received_before, seller, created_by, source,
      kind, lines, note, order_date, reverse_charge, round_off, bill_state, bill_code,
      ship_name, ship_address, payment_mode, buyer_order_no, dispatched_through)
  values (num, v_fy, v_n, v_date, null, case when gstin is null then 'domestic' else 'commercial' end,
      left(trim(p ->> 'name'), 120), left(trim(p ->> 'address'), 400), nullif(left(trim(coalesce(p ->> 'phone', '')), 20), ''),
      gstin, gst_state_name(pos), pos, pos = co_code,
      left(out -> 0 ->> 'd', 160) || case when k > 1 then ' and ' || (k - 1) || ' more item' || case when k > 2 then 's' else '' end else '' end,
      null, grand,
      case when total > 0 then round((gt + gtax) * 100 / total, 2) else 0 end, coalesce(top_goods, 0), coalesce(top_serv, 0),
      gt, gtax, st, stax, null, null, 0, co, auth.uid(), 'crm',
      'items', out, nullif(left(trim(coalesce(p ->> 'note', '')), 500), ''), nullif(p ->> 'order_date', '')::date,
      coalesce((p ->> 'reverse_charge')::boolean, false), ro, gst_state_name(bill), bill,
      nullif(left(trim(coalesce(p ->> 'ship_name', '')), 120), ''), nullif(left(trim(coalesce(p ->> 'ship_address', '')), 400), ''),
      nullif(left(trim(coalesce(p ->> 'payment_mode', '')), 40), ''), nullif(left(trim(coalesce(p ->> 'buyer_order_no', '')), 60), ''),
      nullif(left(trim(coalesce(p ->> 'dispatched_through', '')), 60), ''))
  returning id into v_id;

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'item_invoice_issued', 'project_invoices', v_id, num || ' · ' || trim(p ->> 'name') || ' · ₹' || grand);
  return jsonb_build_object('id', v_id, 'invoice_number', num, 'grand_total', grand);
end;$$;

revoke all on function raise_item_invoice(jsonb) from public, anon;
grant execute on function raise_item_invoice(jsonb) to authenticated;
grant execute on function gstin_ok(text), gst_state_name(text), gst_rate_ok(numeric) to authenticated;

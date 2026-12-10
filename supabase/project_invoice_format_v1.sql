-- ═══════════════════════════════════════════════════════════════
-- project_invoice_format_v1.sql
-- The company's own tax invoice layout, 10 Dec 2026 (B2B / B2C type, seller block with logo, invoice no / date /
-- reverse charge / mode of payment / buyer's order no / dispatched through, Bill to + Ship to, two lines
-- (70% goods per kWp, 30% services per job), bill of materials with HSN, GST-rate summary, bank details).
--   · Print details that do not change any amount can be filled in or corrected after the invoice is raised
--     (also on old recorded invoices): system type, ship-to, mode of payment, buyer's order no, dispatched
--     through, the bill of materials. Amounts, number, date, customer and GSTIN stay fixed.
--   · Default HSN 85414300 (solar modules) and SAC 995461, as on the company's invoices, replacing the earlier
--     4-digit defaults if they were never changed.
-- Needs project_invoice_v1.sql and project_invoice_old_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table project_invoices add column if not exists system_type        text not null default 'On-Grid';
alter table project_invoices add column if not exists ship_name          text;      -- null = same as bill to
alter table project_invoices add column if not exists ship_address       text;
alter table project_invoices add column if not exists payment_mode       text;
alter table project_invoices add column if not exists buyer_order_no     text;
alter table project_invoices add column if not exists dispatched_through text;
alter table project_invoices add column if not exists bom                jsonb not null default '[]';   -- [{d, hsn, qty, unit}]

update business_settings set data = data || '{"hsn_goods": "85414300"}' where key = 'invoice' and coalesce(data ->> 'hsn_goods', '8541') = '8541';
update business_settings set data = data || '{"sac_service": "995461"}' where key = 'invoice' and coalesce(data ->> 'sac_service', '9954') = '9954';
update business_settings set data = data || '{"terms": "1. Goods once sold will not be taken back or exchanged.  2. Payment to be made by A/c Payee Cheque / NEFT / RTGS / UPI only."}'
 where key = 'invoice' and coalesce(data ->> 'terms', '') in ('', 'Goods once sold will not be taken back. Warranty as per the manufacturer''s terms.');
update business_settings set data = data || '{"declaration": "We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.", "payment_mode": "NEFT/RTGS"}'
 where key = 'invoice' and not (data ? 'declaration');

create or replace function update_invoice_details(p_id uuid, p_d jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare i project_invoices%rowtype; b jsonb := '[]'; x jsonb; n int := 0;
  st text := nullif(trim(p_d ->> 'system_type'), '');
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager changes invoices.'; end if;
  select * into i from project_invoices where id = p_id for update;
  if not found then raise exception 'Invoice not found.'; end if;
  if st is not null and st not in ('On-Grid', 'Hybrid', 'Off-Grid', 'Solar Pump') then raise exception 'System type is On-Grid, Hybrid, Off-Grid or Solar Pump.'; end if;
  if jsonb_typeof(coalesce(p_d -> 'bom', '[]')) <> 'array' then raise exception 'The bill of materials must be a list.'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_d -> 'bom', '[]')) loop
    continue when coalesce(trim(x ->> 'd'), '') = '';
    n := n + 1;
    if n > 60 then raise exception 'At most 60 bill-of-material lines.'; end if;
    b := b || jsonb_build_array(jsonb_build_object('d', left(trim(x ->> 'd'), 120), 'hsn', left(coalesce(trim(x ->> 'hsn'), ''), 10),
                                                   'qty', left(coalesce(trim(x ->> 'qty'), ''), 12), 'unit', left(coalesce(trim(x ->> 'unit'), ''), 10)));
  end loop;
  update project_invoices set
    system_type        = coalesce(st, system_type),
    ship_name          = nullif(left(trim(coalesce(p_d ->> 'ship_name', '')), 120), ''),
    ship_address       = nullif(left(trim(coalesce(p_d ->> 'ship_address', '')), 300), ''),
    payment_mode       = nullif(left(trim(coalesce(p_d ->> 'payment_mode', '')), 40), ''),
    buyer_order_no     = nullif(left(trim(coalesce(p_d ->> 'buyer_order_no', '')), 60), ''),
    dispatched_through = nullif(left(trim(coalesce(p_d ->> 'dispatched_through', '')), 60), ''),
    bom                = case when p_d ? 'bom' then b else bom end
   where id = p_id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'invoice_details_updated', 'project_invoices', p_id, i.invoice_number || ': print details');
end;$$;
revoke all on function update_invoice_details(uuid, jsonb) from public, anon;
grant execute on function update_invoice_details(uuid, jsonb) to authenticated;

-- Print details of a tax invoice (ship-to, mode of payment, bill of materials …) can be filled in after raising;
-- amounts stay fixed. Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f3c01', 'pf-ceo@gss.test', now(), '{"full_name":"PF CEO"}'),
 ('00000000-0000-0000-0000-0000000f3c02', 'pf-staff@gss.test', now(), '{"full_name":"PF Staff"}');
update profiles set status = 'active' where email like 'pf-%@gss.test';
update profiles set role = 'admin' where email = 'pf-ceo@gss.test';

select pg_temp.ok((select data ->> 'hsn_goods' = '85414300' and data ->> 'sac_service' = '995461' and data ->> 'terms' like '1. Goods once sold%'
                   from business_settings where key = 'invoice'), 'new HSN / SAC / terms defaults');

-- the sample invoice: 51 kWp, ₹18,53,660, Puducherry B2B
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f3c01');
select record_past_invoice('TST/26-27/001', date '2026-11-05', 1853660, 'SAMPLE TRADERS PRIVATE LIMITED', E'12 SAMPLE MAIN ROAD\nSAMPLE NAGAR\nPuducherry - 605000',
  null, '34AAAAA0000A1Z5', '34', 'commercial', null, 51);
commit;
select pg_temp.ok((select goods_taxable = 1235773.33 and goods_gst = 61788.67 and service_taxable = 471269.49 and service_gst = 84828.51
                          and goods_taxable + service_taxable = 1707042.82 and hsn_goods = '85414300' and sac_service = '995461' and system_type = 'On-Grid'
                   from project_invoices where invoice_number = 'TST/26-27/001'), 'sample invoice figures');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f3c02');
select pg_temp.fails($$select update_invoice_details((select id from project_invoices limit 1), '{}')$$, 'staff edits details', 'Only the CEO');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f3c01');
select pg_temp.fails($$select update_invoice_details((select id from project_invoices where invoice_number = 'TST/26-27/001'), '{"system_type": "Wind"}')$$, 'bad system type', 'System type');
select update_invoice_details((select id from project_invoices where invoice_number = 'TST/26-27/001'),
  '{"payment_mode": "NEFT/RTGS", "buyer_order_no": " PO-77 ", "ship_name": "", "bom": [
     {"d": "Solar Panel Mono PERC TOPCON 720 Wp", "hsn": "85414300", "qty": "72", "unit": "Nos"},
     {"d": "  ", "hsn": "x"},
     {"d": "Solar Panel Mounting Structure (GI / Al) – 51 kW", "hsn": "73089090", "qty": "As Reqd", "unit": "Nos"}],
   "grand_total": 1}');
commit;
select pg_temp.ok((select payment_mode = 'NEFT/RTGS' and buyer_order_no = 'PO-77' and ship_name is null and jsonb_array_length(bom) = 2
                          and bom -> 1 ->> 'qty' = 'As Reqd' and grand_total = 1853660
                   from project_invoices where invoice_number = 'TST/26-27/001'), 'details saved, blank BOM line dropped, amounts untouched');

select 'ALL INVOICE FORMAT CHECKS PASSED';

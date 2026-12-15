-- Invoice maker: item-wise invoices share the project-invoice series; figures, checks, rounding; materials list access.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then return; end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f1e01', 'ii-ceo@gss.test', now(), '{"full_name":"II CEO"}'),
 ('00000000-0000-0000-0000-0000000f1e02', 'ii-acc@gss.test', now(), '{"full_name":"II Accounts"}'),
 ('00000000-0000-0000-0000-0000000f1e03', 'ii-x@gss.test',   now(), '{"full_name":"II Staff"}');
update profiles set status = 'active' where email like 'ii-%@gss.test';
update profiles set role = 'admin' where email = 'ii-ceo@gss.test';
update profiles set invoice_access = true where email = 'ii-acc@gss.test';
insert into business_settings (key, data) values ('company', '{"name": "Test Co", "state": "Puducherry"}')
  on conflict (key) do update set data = business_settings.data || '{"state": "Puducherry"}';

-- GSTIN check digit: exactly one last character is valid
select pg_temp.ok((select count(*) = 1 from regexp_split_to_table('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', '') c where gstin_ok('33ABCDE1234F1Z' || c)), 'one valid check digit');
select pg_temp.ok(not gstin_ok('33ABCDE1234F1Z') and not gstin_ok(null), 'bad GSTINs');
select pg_temp.ok(gst_rate_ok(5) and gst_rate_ok(40) and not gst_rate_ok(15), 'GST slabs');

-- Materials list: invoice staff add; plain staff cannot see it
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e02');
insert into invoice_items (name, hsn, unit, rate, gst_pct) values ('II Inverter 3.3 kW', '85044090', 'Nos', 17500, 5);
select pg_temp.fails($f$insert into invoice_items (name, hsn, gst_pct) values ('II Bad', '12', 18)$f$, 'short HSN');
select pg_temp.fails($f$insert into invoice_items (name, gst_pct) values ('II Bad rate', 15)$f$, 'not a GST rate');
select pg_temp.fails($f$insert into invoice_items (name, gst_pct) values (' ii inverter 3.3 KW', 5)$f$, 'duplicate name');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e03');
select pg_temp.ok((select count(*) = 0 from invoice_items), 'plain staff see no materials');
select pg_temp.fails($f$select raise_item_invoice('{}')$f$, 'plain staff raise');
commit;

-- The sample invoice: Tamil Nadu buyer, unregistered → IGST; 17,500 @5% + 32 × 300 @18% + labour 2 × 1,000 @18%
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e02');
select raise_item_invoice(jsonb_build_object('date', (now() at time zone 'Asia/Kolkata')::date, 'name', 'Sample Buyer Pvt Ltd',
  'address', E'12, Main Road\nVanur', 'bill_code', '33', 'place_code', '33', 'payment_mode', 'NEFT/RTGS', 'note', 'Test note',
  'lines', '[{"d":"Inverter","hsn":"85044090","qty":1,"unit":"Nos","rate":17500,"gst":5},
            {"d":"Rail with clamps","hsn":"76109090","qty":32,"unit":"Nos","rate":300,"gst":18},
            {"d":"Installation labour","hsn":"995461","qty":2,"unit":"Person","rate":1000,"gst":18},
            {"d":"","qty":""}]'::jsonb));
commit;
select pg_temp.ok((select kind = 'items' and not intra_state and grand_total = 32063 and round_off = 0 and jsonb_array_length(lines) = 3
  and goods_taxable = 27100 and goods_gst = 2603 and service_taxable = 2000 and service_gst = 360 and place_state = 'Tamil Nadu'
  and bill_code = '33' and customer_gstin is null and note = 'Test note' and description = 'Inverter and 2 more items'
  from project_invoices where customer_name = 'Sample Buyer Pvt Ltd'), 'sample figures');

-- Puducherry buyer → CGST + SGST; the total is rounded to the rupee; numbers continue the same series
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1e01');
select raise_item_invoice(jsonb_build_object('date', (now() at time zone 'Asia/Kolkata')::date, 'name', 'II Local', 'address', 'Lawspet',
  'bill_code', '34', 'lines', '[{"d":"Cable","hsn":"85444999","qty":3,"unit":"Mts","rate":33.33,"gst":18}]'::jsonb));
select pg_temp.fails($f$select raise_item_invoice(jsonb_build_object('date', current_date, 'name', 'X', 'address', 'Y', 'gstin', '33ABCDE1234F1Z0', 'lines', '[{"d":"A","hsn":"8504","qty":1,"rate":1,"gst":18}]'::jsonb))$f$, 'wrong GSTIN check digit');
select pg_temp.fails($f$select raise_item_invoice(jsonb_build_object('date', current_date, 'name', 'X', 'address', 'Y', 'bill_code', '34', 'lines', '[{"d":"A","hsn":"85","qty":1,"rate":1,"gst":18}]'::jsonb))$f$, 'short HSN on a line');
select pg_temp.fails($f$select raise_item_invoice(jsonb_build_object('date', current_date, 'name', 'X', 'address', 'Y', 'bill_code', '34', 'lines', '[{"d":"A","hsn":"8504","qty":1,"rate":1,"gst":15}]'::jsonb))$f$, 'not a GST rate');
select pg_temp.fails($f$select raise_item_invoice(jsonb_build_object('date', current_date + 1, 'name', 'X', 'address', 'Y', 'bill_code', '34', 'lines', '[{"d":"A","hsn":"8504","qty":1,"rate":1,"gst":18}]'::jsonb))$f$, 'future date');
commit;
select pg_temp.ok((select intra_state and grand_total = 118 and round_off = 0.01 from project_invoices where customer_name = 'II Local'), 'rounded, intra-state');
select pg_temp.ok((select max(seq) - min(seq) = 1 from project_invoices where customer_name in ('Sample Buyer Pvt Ltd', 'II Local')), 'one series');

select 'ALL ITEM INVOICE CHECKS PASSED';

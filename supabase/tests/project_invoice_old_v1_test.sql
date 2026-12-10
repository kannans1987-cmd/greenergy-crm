-- Invoices for projects without a job card, and old invoices recorded with their original number and date.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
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
 ('00000000-0000-0000-0000-0000000f2c01', 'po-ceo@gss.test', now(), '{"full_name":"PO CEO"}'),
 ('00000000-0000-0000-0000-0000000f2c02', 'po-staff@gss.test', now(), '{"full_name":"PO Staff"}'),
 ('00000000-0000-0000-0000-0000000f2c03', 'po-am@gss.test', now(), '{"full_name":"PO Admin Manager"}');
update profiles set status = 'active' where email like 'po-%@gss.test';
update profiles set role = 'admin' where email = 'po-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'po-am@gss.test';
update business_settings set data = data || '{"state": "Puducherry", "gstin": "34AAAAA1111A1Z5"}' where key = 'company';
update business_settings set data = data || '{"format": "GSS/{FY2}/{N}", "digits": 4}' where key = 'invoice';

-- b1: old Tamil Nadu project with no job card and no milestones · b2: old Puducherry home, no job card
insert into projects (id, name, customer_name, customer_mobile, site_address, capacity_kwp, project_type, region, status, order_value) values
 ('f2000000-0000-0000-0000-0000000000b1', 'PO Old shop', 'PO Old Shop', '+91 90000 82001', 'Tindivanam', 10, 'commercial', 'tamilnadu', 'in_progress', 500000),
 ('f2000000-0000-0000-0000-0000000000b2', 'PO Old home', 'PO Old Home', '+91 90000 82002', 'Reddiarpalayam', 3, 'residential', 'puducherry', 'in_progress', 200000);

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f2c02');
select pg_temp.fails($$select record_past_invoice('X/1', current_date, 1000, 'A', 'B')$$, 'staff records', 'Only the CEO');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f2c01');
-- no job card: needs the confirmation, then a normal CRM invoice (Tamil Nadu → IGST)
select pg_temp.fails($$select raise_project_invoice('f2000000-0000-0000-0000-0000000000b1', current_date, 500000, 'PO Old Shop', 'Tindivanam')$$, 'no job card, not confirmed', 'confirm that the system');
select pg_temp.fails($$select raise_project_invoice('f2000000-0000-0000-0000-0000000000b1', current_date - 60, 500000, 'PO Old Shop', 'Tindivanam', null, null, null, true)$$, 'new invoice 60 days back', 'Record an old invoice');
select raise_project_invoice('f2000000-0000-0000-0000-0000000000b1', current_date, 500000, 'PO Old Shop', 'Tindivanam', null, null, null, true);

-- an old invoice from May 2023 (goods at 12%) for the old home
select record_past_invoice('gss/23-24/0145', date '2023-05-10', 200000, '', '', 'f2000000-0000-0000-0000-0000000000b2');
-- the same project cannot get a CRM invoice on top of it
select pg_temp.fails($$select raise_project_invoice('f2000000-0000-0000-0000-0000000000b2', current_date, 200000, 'PO Old Home', 'Reddiarpalayam', null, null, null, true)$$, 'CRM invoice over a recorded one', 'already has an invoice');
-- June 2020 (goods at 5%), a customer not in the CRM, B2B, figures exactly as printed
select record_past_invoice('INV-2020-031', date '2020-06-01', 300000, 'Old Factory Pvt Ltd', 'Thattanchavady, Puducherry', null,
  '34abcde1234f1z5', '34', 'commercial', null, 15, null, null, null, null, 10000.01, 13728.81);
select pg_temp.fails($$select record_past_invoice('Inv-2020-031', date '2020-06-02', 1000, 'A', 'B')$$, 'same number again', 'already in the CRM');
select pg_temp.fails($$select record_past_invoice('X/9', current_date + 1, 1000, 'A', 'B')$$, 'future', 'future');
select pg_temp.fails($$select record_past_invoice('X/9', date '2017-06-30', 1000, 'A', 'B')$$, 'before GST', '1 Jul 2017');
select pg_temp.fails($$select record_past_invoice('X/9', date '2022-01-01', 1000, 'A', 'B', null, null, '99')$$, 'unknown state', 'place of supply');
select pg_temp.fails($$select record_past_invoice('X/9', date '2022-01-01', 1000, 'A', 'B', null, null, null, null, null, null, null, null, null, null, 900, 0)$$, 'GST bigger than the goods part', 'do not fit');
-- an old invoice in the current series moves the series on: the next CRM invoice follows it
select record_past_invoice(invoice_number_format('GSS/{FY2}/{N}', fy_label(current_date), 70, 4), current_date, 100000, 'Walk-in', 'Lawspet');
commit;

select pg_temp.ok((select source = 'crm' and not intra_state and place_code = '33' and seq = 1 and customer_name = 'PO Old Shop'
                   from project_invoices where project_id = 'f2000000-0000-0000-0000-0000000000b1'), 'no-job-card project invoiced, IGST');
select pg_temp.ok((select source = 'recorded' and invoice_number = 'GSS/23-24/0145' and fy = '2023-24' and seq = 145
                          and goods_gst_pct = 12 and goods_gst = 15000.00 and service_gst = 9152.54
                          and goods_taxable + goods_gst + service_taxable + service_gst = 200000
                          and customer_name = 'PO Old Home' and customer_address = 'Reddiarpalayam' and intra_state and category = 'domestic'
                   from project_invoices where invoice_number = 'GSS/23-24/0145'), 'May 2023 invoice at 12% on goods, details from the project');
select pg_temp.ok((select goods_gst_pct = 5 and goods_gst = 10000.01 and service_gst = 13728.81 and project_id is null
                          and customer_gstin = '34ABCDE1234F1Z5' and goods_taxable + goods_gst + service_taxable + service_gst = 300000
                   from project_invoices where invoice_number = 'INV-2020-031'), 'June 2020 invoice as printed, no project');
select pg_temp.ok((select seq = 70 from project_invoices where source = 'recorded' and customer_name = 'Walk-in'), 'old invoice in the series keeps its number');
select pg_temp.ok(solar_goods_gst_on(date '2021-09-30') = 5 and solar_goods_gst_on(date '2021-10-01') = 12
              and solar_goods_gst_on(date '2025-09-21') = 12 and solar_goods_gst_on(date '2025-09-22') = 5, 'rate history');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f2c01');
select pg_temp.ok(next_invoice_number_preview() like '%/0071', 'next CRM number after the recorded 70');
commit;

-- Deleting a wrong record: CEO only, with a reason, only recorded invoices
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f2c03');
select pg_temp.fails($$select delete_recorded_invoice((select id from project_invoices where invoice_number = 'INV-2020-031'), 'typo')$$, 'admin manager deletes', 'Only the CEO');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f2c01');
select pg_temp.fails($$select delete_recorded_invoice((select id from project_invoices where source = 'crm' limit 1), 'wrong')$$, 'delete a CRM invoice', 'cancelled, not deleted');
select pg_temp.fails($$select delete_recorded_invoice((select id from project_invoices where invoice_number = 'INV-2020-031'), '')$$, 'delete without reason', 'Say why');
select delete_recorded_invoice((select id from project_invoices where invoice_number = 'INV-2020-031'), 'Typed the wrong total');
commit;
select pg_temp.ok(not exists (select 1 from project_invoices where invoice_number = 'INV-2020-031')
              and exists (select 1 from audit_log where action_type = 'project_invoice_record_deleted' and description like 'INV-2020-031: Typed%'), 'record deleted, audit kept');

select 'ALL OLD INVOICE CHECKS PASSED';

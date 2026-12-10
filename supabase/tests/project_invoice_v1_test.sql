-- Project tax invoices: 70:30 GST worked back out of the GST-inclusive total, the CEO's own number series,
-- after commissioning only, one live invoice per project, cancel with a reason.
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
 ('00000000-0000-0000-0000-0000000f1c01', 'pi-ceo@gss.test', now(), '{"full_name":"PI CEO"}'),
 ('00000000-0000-0000-0000-0000000f1c02', 'pi-staff@gss.test', now(), '{"full_name":"PI Staff"}'),
 ('00000000-0000-0000-0000-0000000f1c03', 'pi-am@gss.test', now(), '{"full_name":"PI Admin Manager"}');
update profiles set status = 'active' where email like 'pi-%@gss.test';
update profiles set role = 'admin' where email = 'pi-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'pi-am@gss.test';
update business_settings set data = data || '{"state": "Puducherry", "gstin": "34AAAAA1111A1Z5"}' where key = 'company';

-- a1 home in Puducherry (2,20,000, commissioned, 1,50,000 received) · a2 shop in Tamil Nadu (3,78,000, commissioned)
-- a3 home not yet commissioned
insert into projects (id, name, customer_name, customer_mobile, site_address, capacity_kwp, project_type, region, status, order_value, job_number) values
 ('f1000000-0000-0000-0000-0000000000a1', 'PI Home', 'PI Home Owner', '+91 90000 81001', 'Lawspet, Puducherry', 3.3, 'residential', 'puducherry', 'in_progress', 220000, 'GSS/JC/2026-27/0901'),
 ('f1000000-0000-0000-0000-0000000000a2', 'PI Shop', 'PI Traders', '+91 90000 81002', 'Villupuram, Tamil Nadu', 6, 'commercial', 'tamilnadu', 'in_progress', 378000, 'GSS/JC/2026-27/0902'),
 ('f1000000-0000-0000-0000-0000000000a3', 'PI Later', 'PI Later', '+91 90000 81003', 'Muthialpet', 2, 'residential', 'puducherry', 'in_progress', 150000, 'GSS/JC/2026-27/0903');
insert into project_stage_history (project_id, stage_code, stage_name, phase, sort_order, is_subsidy, status)
  select x.id, t.stage_code, t.stage_name, t.phase, t.sort_order, t.is_subsidy,
         case when t.stage_code = 'commissioning' and x.id <> 'f1000000-0000-0000-0000-0000000000a3' then 'completed' else 'pending' end
    from project_stage_template() t, (values ('f1000000-0000-0000-0000-0000000000a1'::uuid), ('f1000000-0000-0000-0000-0000000000a2'::uuid), ('f1000000-0000-0000-0000-0000000000a3'::uuid)) x(id);
insert into project_payments (project_id, milestone_name, amount, status) values
 ('f1000000-0000-0000-0000-0000000000a1', 'Advance', 150000, 'paid'),
 ('f1000000-0000-0000-0000-0000000000a1', 'Balance', 70000, 'pending');

-- Staff cannot raise, set the series or read invoices
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c02');
select pg_temp.fails($$select raise_project_invoice('f1000000-0000-0000-0000-0000000000a1', current_date, 220000, 'X', 'Y')$$, 'staff raises', 'Only the CEO');
select pg_temp.fails($$select set_invoice_next_number(5)$$, 'staff sets the series', 'Only the CEO');
commit;

-- The CEO continues their own series from 58; the admin manager cannot set it
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c03');
select pg_temp.fails($$select set_invoice_next_number(58)$$, 'admin manager sets the series', 'Only the CEO');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c01');
select pg_temp.ok(set_invoice_next_number(58) = 'GSS/' || right(split_part(fy_label(current_date), '-', 1), 2) || '-' || split_part(fy_label(current_date), '-', 2) || '/0058', 'series continues at 58');
select pg_temp.ok(next_invoice_number_preview() like 'GSS/%/0058', 'preview shows 58');
-- not before commissioning
select pg_temp.fails($$select raise_project_invoice('f1000000-0000-0000-0000-0000000000a3', current_date, 150000, 'PI Later', 'Muthialpet')$$, 'before commissioning', 'after commissioning');
select pg_temp.fails($$select raise_project_invoice('f1000000-0000-0000-0000-0000000000a1', current_date + 1, 220000, 'PI Home Owner', 'Lawspet')$$, 'future date', 'future');
select pg_temp.fails($$select raise_project_invoice('f1000000-0000-0000-0000-0000000000a2', current_date, 378000, 'PI Traders', 'Villupuram', '33ABC')$$, 'bad GSTIN', 'not valid');
-- the home: B2C, Puducherry → CGST + SGST
select raise_project_invoice('f1000000-0000-0000-0000-0000000000a1', current_date, 220000, 'PI Home Owner', 'Lawspet, Puducherry');
select pg_temp.fails($$select raise_project_invoice('f1000000-0000-0000-0000-0000000000a1', current_date, 220000, 'PI Home Owner', 'Lawspet')$$, 'second invoice for the project', 'already has an invoice');
-- the shop: B2B, Tamil Nadu site → IGST
select raise_project_invoice('f1000000-0000-0000-0000-0000000000a2', current_date, 378000, 'PI Traders Pvt Ltd', 'Main Road, Villupuram', ' 33abcde1234f1z5 ');
commit;

-- The skill's worked examples: 2,20,000 → 7,333.33 / 10,067.80 / 2,02,598.87 ; 3,78,000 → 12,600.00 / 17,298.31 / 3,48,101.69
select pg_temp.ok((select goods_gst = 7333.33 and service_gst = 10067.80 and goods_taxable + service_taxable = 202598.87
                          and goods_taxable + goods_gst + service_taxable + service_gst = grand_total
                          and intra_state and place_code = '34' and category = 'domestic' and customer_gstin is null
                          and received_before = 150000 and seq = 58 and invoice_number like '%/0058' and seller ->> 'gstin' = '34AAAAA1111A1Z5'
                          and description like '%3.3 kWp grid-connected solar%'
                   from project_invoices where project_id = 'f1000000-0000-0000-0000-0000000000a1'), 'home invoice figures');
select pg_temp.ok((select goods_gst = 12600.00 and service_gst = 17298.31 and goods_taxable + service_taxable = 348101.69
                          and not intra_state and place_code = '33' and category = 'commercial' and customer_gstin = '33ABCDE1234F1Z5'
                          and seq = 59 and hsn_goods = '85414300' and sac_service = '995461'
                   from project_invoices where project_id = 'f1000000-0000-0000-0000-0000000000a2'), 'shop invoice figures');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c02');
select pg_temp.ok((select count(*) = 0 from project_invoices), 'staff cannot read invoices');
update project_invoices set grand_total = 1;  -- ignored: no write policy
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c01');
-- invoices cannot be edited, even by the CEO (no write policy): the update touches nothing
update project_invoices set grand_total = 1;
select pg_temp.ok((select count(*) = 2 from project_invoices where grand_total > 1), 'issued invoices unchanged');
-- the series cannot go back over issued numbers
select pg_temp.fails($$select set_invoice_next_number(59)$$, 'series back to 59', 'already issued');
-- a too-long format is refused
update business_settings set data = data || '{"format": "GREENERGY/INV/{FY}/{N}"}' where key = 'invoice';
select pg_temp.fails($$select set_invoice_next_number(70)$$, 'format over 16 characters', '16 characters');
update business_settings set data = data || '{"format": "GSS/{FY2}/{N}"}' where key = 'invoice';
-- cancel needs a reason; then a corrected invoice gets the next number
select pg_temp.fails($$select cancel_project_invoice((select id from project_invoices where seq = 58), '')$$, 'cancel without reason', 'Say why');
select cancel_project_invoice((select id from project_invoices where seq = 58), 'Wrong customer name');
select raise_project_invoice('f1000000-0000-0000-0000-0000000000a1', current_date, 220000, 'PI Home Owner (corrected)', 'Lawspet, Puducherry');
commit;
select pg_temp.ok((select status = 'cancelled' and cancel_reason = 'Wrong customer name' from project_invoices where seq = 58), 'number 58 kept, cancelled');
select pg_temp.ok((select customer_name = 'PI Home Owner (corrected)' and status = 'issued' from project_invoices where seq = 60), 'corrected invoice is 60');
select pg_temp.ok(exists (select 1 from audit_log where action_type = 'project_invoice_cancelled'), 'cancel audited');

-- the admin manager can raise too (completed project, no commissioning needed)
set session_replication_role = replica; update projects set status = 'completed' where id = 'f1000000-0000-0000-0000-0000000000a3'; set session_replication_role = origin;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1c03');
select raise_project_invoice('f1000000-0000-0000-0000-0000000000a3', current_date, 150000.004, 'PI Later', 'Muthialpet', null, 'domestic');
commit;
select pg_temp.ok((select seq = 61 and grand_total = 150000.00 and goods_taxable + goods_gst + service_taxable + service_gst = 150000.00 from project_invoices where project_id = 'f1000000-0000-0000-0000-0000000000a3'), 'admin manager raised 61, ties out');

select 'ALL PROJECT INVOICE CHECKS PASSED';

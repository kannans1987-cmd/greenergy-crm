-- Invoice access for chosen staff: the CEO ticks a person (e.g. the Sr Admin Manager), who can then raise, record,
-- cancel and read invoices; the number series and deleting records stay with the CEO.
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
 ('00000000-0000-0000-0000-0000000f4c01', 'ia-ceo@gss.test', now(), '{"full_name":"IA CEO"}'),
 ('00000000-0000-0000-0000-0000000f4c02', 'ia-sr@gss.test', now(), '{"full_name":"IA Senior"}'),
 ('00000000-0000-0000-0000-0000000f4c03', 'ia-staff@gss.test', now(), '{"full_name":"IA Staff"}');
update profiles set status = 'active' where email like 'ia-%@gss.test';
update profiles set role = 'admin' where email = 'ia-ceo@gss.test';
update profiles set allocation_level = 'senior', designation = 'Sr Admin Manager' where email = 'ia-sr@gss.test';

insert into projects (id, name, customer_name, customer_mobile, site_address, capacity_kwp, project_type, region, status, order_value) values
 ('f4000000-0000-0000-0000-0000000000c1', 'IA Home', 'IA Home', '+91 90000 84001', 'Lawspet', 3, 'residential', 'puducherry', 'in_progress', 200000);

-- Before the tick: the Sr cannot raise or read
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c02');
select pg_temp.fails($$select raise_project_invoice('f4000000-0000-0000-0000-0000000000c1', current_date, 200000, 'IA Home', 'Lawspet', null, null, null, true)$$, 'Sr raises before the tick', 'invoice access');
select pg_temp.fails($$update profiles set invoice_access = true where id = auth.uid()$$, 'Sr ticks self', 'Only the CEO');
commit;

-- The CEO ticks the Sr
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c01');
update profiles set invoice_access = true where email = 'ia-sr@gss.test';
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c02');
select pg_temp.ok((select count(*) = 1 from projects where id = 'f4000000-0000-0000-0000-0000000000c1'), 'Sr with invoice access sees the project');
update projects set notes = 'changed by Sr' where id = 'f4000000-0000-0000-0000-0000000000c1';   -- ignored: view only
select raise_project_invoice('f4000000-0000-0000-0000-0000000000c1', current_date, 200000, 'IA Home', 'Lawspet', null, null, null, true);
select record_past_invoice('OLD-77', date '2024-03-01', 100000, 'IA Old Customer', 'Muthialpet');
select update_invoice_details((select id from project_invoices where project_id = 'f4000000-0000-0000-0000-0000000000c1'), '{"payment_mode": "UPI"}');
select pg_temp.ok((select count(*) = 2 from project_invoices), 'Sr reads invoices');
select pg_temp.ok(next_invoice_number_preview() is not null, 'Sr sees the next number');
select pg_temp.fails($$select set_invoice_next_number(500)$$, 'Sr sets the series', 'Only the CEO');
select pg_temp.fails($$select delete_recorded_invoice((select id from project_invoices where invoice_number = 'OLD-77'), 'typo')$$, 'Sr deletes a record', 'Only the CEO');
select cancel_project_invoice((select id from project_invoices where project_id = 'f4000000-0000-0000-0000-0000000000c1'), 'Wrong name');
commit;
select pg_temp.ok((select status = 'cancelled' and payment_mode = 'UPI' from project_invoices where project_id = 'f4000000-0000-0000-0000-0000000000c1'), 'Sr cancelled, details saved');
select pg_temp.ok((select notes is distinct from 'changed by Sr' from projects where id = 'f4000000-0000-0000-0000-0000000000c1'), 'Sr cannot change the project');

-- Plain staff without the tick: nothing
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c03');
select pg_temp.ok((select count(*) = 0 from project_invoices), 'staff cannot read');
select pg_temp.fails($$select record_past_invoice('OLD-78', date '2024-03-01', 1000, 'A', 'B')$$, 'staff records', 'Only the CEO');
commit;

-- Tick removed: refused again
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c01');
update profiles set invoice_access = false where email = 'ia-sr@gss.test';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f4c02');
select pg_temp.ok((select count(*) = 0 from project_invoices), 'Sr cannot read after the untick');
select pg_temp.ok((select count(*) = 0 from projects where id = 'f4000000-0000-0000-0000-0000000000c1'), 'Sr no longer sees the project');
commit;

select 'ALL INVOICE ACCESS CHECKS PASSED';

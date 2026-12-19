-- Payment receipts: numbered per financial year, returned by record_payment, CEO-only cancel reverses the amount.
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
 ('00000000-0000-0000-0000-0000000f9d01', 'pr-ceo@gss.test', now(), '{"full_name":"PR CEO"}'),
 ('00000000-0000-0000-0000-0000000f9d02', 'pr-am@gss.test',  now(), '{"full_name":"PR Admin Manager"}'),
 ('00000000-0000-0000-0000-0000000f9d03', 'pr-x@gss.test',   now(), '{"full_name":"PR Staff"}');
update profiles set status = 'active' where email like 'pr-%@gss.test';
update profiles set role = 'admin' where email = 'pr-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'pr-am@gss.test';
insert into projects (id, name, customer_name, status, job_number, order_value) values
 ('9d000000-0000-0000-0000-0000000000a1', 'PR job', 'PR Customer', 'in_progress', 'GSS/JC/2026-27/0960', 200000);
insert into project_payments (id, project_id, milestone_name, percentage, amount, status) values
 ('9d000000-0000-0000-0000-0000000000b1', '9d000000-0000-0000-0000-0000000000a1', 'Advance on order (50%)', 50, 100000, 'pending'),
 ('9d000000-0000-0000-0000-0000000000b2', '9d000000-0000-0000-0000-0000000000a1', 'Final (50%)', 50, 100000, 'pending');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9d02');
select pg_temp.ok((select (record_payment('9d000000-0000-0000-0000-0000000000b1', 60000, 'upi', 'UTR1', '2026-03-31')->>'receipt_number') = 'GSS/RCT/2025-26/0001'), 'old-FY receipt number');
select pg_temp.ok((select (r->>'receipt_number') = 'GSS/RCT/2026-27/0001' and (r->>'due')::numeric = 0 and r ? 'receipt_id'
  from (select record_payment('9d000000-0000-0000-0000-0000000000b1', 40000, 'neft', 'UTR2', '2026-12-18') r) x), 'this-FY receipt number');
select pg_temp.fails($f$insert into payment_receipts (payment_id, project_id, amount, received_on) values ('9d000000-0000-0000-0000-0000000000b2', '9d000000-0000-0000-0000-0000000000a1', 5, current_date)$f$, 'direct insert');
select pg_temp.fails($f$select cancel_payment_receipt((select id from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), 'wrong amount')$f$, 'admin manager cancels');
commit;
select pg_temp.ok((select status = 'paid' and amount_received = 100000 from project_payments where id = '9d000000-0000-0000-0000-0000000000b1'), 'advance paid');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9d03');
select pg_temp.fails($f$select cancel_payment_receipt((select id from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), 'x y z')$f$, 'staff cancels');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9d01');
select pg_temp.fails($f$select cancel_payment_receipt((select id from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), '')$f$, 'cancel with no reason');
select cancel_payment_receipt((select id from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), 'Entered twice');
select pg_temp.fails($f$select cancel_payment_receipt((select id from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), 'again')$f$, 'cancel twice');
commit;
select pg_temp.ok((select status = 'partial' and amount_received = 60000 and paid_date is null from project_payments where id = '9d000000-0000-0000-0000-0000000000b1'), 'cancel reverses the amount');
select pg_temp.ok((select cancelled_at is not null and cancel_reason = 'Entered twice' from payment_receipts where receipt_number = 'GSS/RCT/2026-27/0001'), 'receipt kept, marked cancelled');

-- The number is never reused
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f9d02');
select pg_temp.ok((select (record_payment('9d000000-0000-0000-0000-0000000000b1', 40000, 'neft', 'UTR3', '2026-12-18')->>'receipt_number') = 'GSS/RCT/2026-27/0002'), 'next number');
commit;
select pg_temp.ok((select count(*) = 3 from payment_receipts where project_id = '9d000000-0000-0000-0000-0000000000a1'), 'three receipts');

select 'ALL PAYMENT RECEIPT CHECKS PASSED';

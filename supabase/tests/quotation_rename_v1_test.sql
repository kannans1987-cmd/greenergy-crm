-- The CEO corrects the customer's name at any stage; nobody else can; prices stay locked.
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

-- r01 CEO · r02 Sr Admin Manager · r03 preparer (with "Quotations: edit & delete")
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000bb01', 'rn-ceo@gss.test', now(), '{"full_name":"RN CEO"}'),
 ('00000000-0000-0000-0000-00000000bb02', 'rn-sr@gss.test',  now(), '{"full_name":"RN Senior"}'),
 ('00000000-0000-0000-0000-00000000bb03', 'rn-a@gss.test',   now(), '{"full_name":"RN Staff"}');
update profiles set status = 'active' where email like 'rn-%@gss.test';
update profiles set role = 'admin' where email = 'rn-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'rn-sr@gss.test';
update profiles set quotation_access = true where email = 'rn-a@gss.test';

insert into quotation_requests (id, customer_name, mobile, status, source, assigned_sales_id, admin_total_cost) values
 ('bb000000-0000-0000-0000-0000000000a1', 'Chandru',  '9751112498', 'owner_approval_pending', 'phone', '00000000-0000-0000-0000-00000000bb03', 250000),
 ('bb000000-0000-0000-0000-0000000000b1', 'Sathiyra', '9000000002', 'sent_to_customer', 'phone', null, 300000);
-- a quotation with a job card
insert into projects (id, name, customer_name, quotation_id, status) values
 ('bb000000-0000-0000-0000-0000000000f1', 'Murugan - 5 kW ongrid', 'Murugan', null, 'planning');
insert into quotation_requests (id, customer_name, mobile, status, source, project_id, job_number) values
 ('bb000000-0000-0000-0000-0000000000c1', 'Murugan', '9000000003', 'project_created', 'phone', 'bb000000-0000-0000-0000-0000000000f1', 'GSS/JC/TEST/1');
insert into job_cards (project_id, job_card_number, customer_name) values ('bb000000-0000-0000-0000-0000000000f1', 'JC-TEST-RN', 'Murugan');

-- Staff (even with edit rights) and the Sr Admin Manager cannot
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000bb03');
select pg_temp.fails($$select rename_quotation_customer('bb000000-0000-0000-0000-0000000000a1', 'Chandrasekar', 'spelling')$$, 'staff renames', 'Only the CEO');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000bb02');
select pg_temp.fails($$select rename_quotation_customer('bb000000-0000-0000-0000-0000000000a1', 'Chandrasekar', 'spelling')$$, 'Sr renames', 'Only the CEO');
commit;

-- CEO: waiting for approval, and already with the customer
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000bb01');
select pg_temp.fails($$select rename_quotation_customer('bb000000-0000-0000-0000-0000000000a1', 'Chandrasekar', '')$$, 'no reason', 'Say why');
select pg_temp.fails($$select rename_quotation_customer('bb000000-0000-0000-0000-0000000000a1', ' ', 'spelling')$$, 'empty name', 'Enter the customer');
select rename_quotation_customer('bb000000-0000-0000-0000-0000000000a1', '  Chandrasekar   R ', 'Full name as on the EB bill');
select rename_quotation_customer('bb000000-0000-0000-0000-0000000000b1', 'Sathiyaraj', 'Spelling mistake');
-- prices are still locked for the CEO after it was shared
select pg_temp.fails($$update quotation_requests set admin_total_cost = 1 where id = 'bb000000-0000-0000-0000-0000000000b1'$$, 'price after sharing', 'locked');
commit;
select pg_temp.ok((select customer_name = 'Chandrasekar R' and status = 'owner_approval_pending' and admin_total_cost = 250000
                   from quotation_requests where id = 'bb000000-0000-0000-0000-0000000000a1'), 'renamed while waiting for approval, nothing else changed');
select pg_temp.ok((select customer_name = 'Sathiyaraj' and status = 'sent_to_customer' from quotation_requests where id = 'bb000000-0000-0000-0000-0000000000b1'), 'renamed after sharing');
select pg_temp.ok(exists (select 1 from quotation_comments where quotation_id = 'bb000000-0000-0000-0000-0000000000a1' and is_internal
                  and content = 'Customer name changed from "Chandru" to "Chandrasekar R". Reason: Full name as on the EB bill'), 'comment on the quotation');
select pg_temp.ok(exists (select 1 from audit_log where action_type = 'quotation_customer_renamed' and metadata ->> 'old' = 'Chandru'), 'audit log');

-- After the job card: the quotation, project and job card all get the new name; the lock still holds otherwise
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000bb01');
select rename_quotation_customer('bb000000-0000-0000-0000-0000000000c1', 'Murugan K', 'Initial missing');
select pg_temp.fails($$update quotation_requests set city = 'Lawspet' where id = 'bb000000-0000-0000-0000-0000000000c1'$$, 'job card quotation still locked', 'locked');
commit;
select pg_temp.ok((select customer_name = 'Murugan K' and job_number = 'GSS/JC/TEST/1' from quotation_requests where id = 'bb000000-0000-0000-0000-0000000000c1'), 'job card quotation renamed');
select pg_temp.ok((select customer_name = 'Murugan K' and name = 'Murugan K - 5 kW ongrid' from projects where id = 'bb000000-0000-0000-0000-0000000000f1'), 'project renamed');
select pg_temp.ok((select customer_name = 'Murugan K' from job_cards where project_id = 'bb000000-0000-0000-0000-0000000000f1'), 'job card renamed');
select pg_temp.ok(coalesce(current_setting('greenergy.converting', true), '') = '', 'bypass switched off again');

select 'ALL CUSTOMER RENAME CHECKS PASSED';

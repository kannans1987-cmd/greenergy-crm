-- Business Development Manager: gives work to the sales team and themselves only; sees all leads, no costing.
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

-- e01 CEO · e02 Sr · e03 Jr · e04 BDM · e05 Sales Executive · e06 Telecaller · e07 Solar Technician · e08 sales-titled Jr
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000bd001', 'bd-ceo@gss.test',   now(), '{"full_name":"BD CEO"}'),
 ('00000000-0000-0000-0000-0000000bd002', 'bd-sr@gss.test',    now(), '{"full_name":"BD Senior"}'),
 ('00000000-0000-0000-0000-0000000bd003', 'bd-jr@gss.test',    now(), '{"full_name":"BD Junior"}'),
 ('00000000-0000-0000-0000-0000000bd004', 'bd-bdm@gss.test',   now(), '{"full_name":"BD Manager"}'),
 ('00000000-0000-0000-0000-0000000bd005', 'bd-sales@gss.test', now(), '{"full_name":"BD Sales"}'),
 ('00000000-0000-0000-0000-0000000bd006', 'bd-tele@gss.test',  now(), '{"full_name":"BD Tele"}'),
 ('00000000-0000-0000-0000-0000000bd007', 'bd-tech@gss.test',  now(), '{"full_name":"BD Tech"}'),
 ('00000000-0000-0000-0000-0000000bd008', 'bd-jrs@gss.test',   now(), '{"full_name":"BD Jr Sales"}');
update profiles set status = 'active' where email like 'bd-%@gss.test';
update profiles set role = 'admin' where email = 'bd-ceo@gss.test';
update profiles set allocation_level = 'senior', designation = 'Sr Admin Manager' where email = 'bd-sr@gss.test';
update profiles set allocation_level = 'junior', designation = 'Jr Admin Manager' where email = 'bd-jr@gss.test';
update profiles set designation = 'Sales Executive' where email = 'bd-sales@gss.test';
update profiles set designation = 'Tele-caller' where email = 'bd-tele@gss.test';
update profiles set designation = 'Solar Technician' where email = 'bd-tech@gss.test';
update profiles set allocation_level = 'junior', designation = 'Sales Coordinator' where email = 'bd-jrs@gss.test';

select pg_temp.ok(is_sales_staff('Business Development Executive') and is_sales_staff('BDE') and is_sales_staff('Marketing Executive')
              and is_sales_staff('Telecaller') and not is_sales_staff('Solar Technician') and not is_sales_staff('Accounts'), 'sales designations');

-- Only the CEO makes someone BDM
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd004');
select pg_temp.fails($f$update profiles set allocation_level = 'bdm' where id = auth.uid()$f$, 'gives self the BDM level');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd001');
update profiles set allocation_level = 'bdm', designation = 'Business Development Manager' where id = '00000000-0000-0000-0000-0000000bd004';
commit;
select pg_temp.ok((select allocation_level = 'bdm' from profiles where id = '00000000-0000-0000-0000-0000000bd004'), 'CEO made the BDM');

insert into quotation_requests (id, customer_name, mobile, city, status, source, assigned_sales_id) values
 ('bd000000-0000-0000-0000-0000000000a1', 'BD Home', '+91 90000 60001', 'Lawspet', 'new', 'phone', null);

-- ═══ Tasks ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd004');
insert into tasks (title, assigned_to) values ('BDM to sales', '00000000-0000-0000-0000-0000000bd005');
insert into tasks (title, assigned_to) values ('BDM to tele', '00000000-0000-0000-0000-0000000bd006');
insert into tasks (title, assigned_to) values ('BDM to self', '00000000-0000-0000-0000-0000000bd004');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000bd002')$f$, 'BDM gives a task to the Sr');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000bd003')$f$, 'BDM gives a task to the Jr');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000bd007')$f$, 'BDM gives a task to a technician');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000bd008')$f$, 'BDM gives a task to a Jr with a sales title');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000bd001')$f$, 'BDM gives a task to the CEO');
commit;
select pg_temp.ok((select count(*) = 3 from tasks where title like 'BDM to %'), 'BDM gave three tasks');

-- ═══ Quotations: sees all leads, logs an enquiry, allots it to sales, marks it hot; no costing ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd004');
select pg_temp.ok((select count(*) = 1 from quotation_requests where id = 'bd000000-0000-0000-0000-0000000000a1'), 'BDM sees the lead');
select pg_temp.ok((select count(*) = 0 from quotation_costings), 'BDM sees no supplier costing');
update quotation_requests set assigned_sales_id = '00000000-0000-0000-0000-0000000bd005', follow_up_manager_id = '00000000-0000-0000-0000-0000000bd006'
 where id = 'bd000000-0000-0000-0000-0000000000a1';
update quotation_requests set lead_temperature = 'hot' where id = 'bd000000-0000-0000-0000-0000000000a1';
select pg_temp.fails($f$update quotation_requests set assigned_engineer_id = '00000000-0000-0000-0000-0000000bd007' where id = 'bd000000-0000-0000-0000-0000000000a1'$f$, 'BDM sends a technician');
select pg_temp.fails($f$update quotation_requests set admin_total_cost = 1 where id = 'bd000000-0000-0000-0000-0000000000a1'$f$, 'BDM changes the price directly');
insert into quotation_requests (customer_name, mobile, city, status, source, assigned_sales_id)
  values ('BD Walk-in', '+91 90000 60002', 'Reddiarpalayam', 'new', 'walk_in', '00000000-0000-0000-0000-0000000bd005');
select pg_temp.fails($f$insert into quotation_requests (customer_name, mobile, status, source, assigned_sales_id) values ('BD Bad', '+91 90000 60003', 'new', 'phone', '00000000-0000-0000-0000-0000000bd002')$f$, 'BDM logs an enquiry for the Sr');
commit;
select pg_temp.ok((select assigned_sales_id = '00000000-0000-0000-0000-0000000bd005' and lead_temperature = 'hot'
                   from quotation_requests where id = 'bd000000-0000-0000-0000-0000000000a1'), 'BDM allotted the lead and marked it hot');
select pg_temp.ok((select created_by = '00000000-0000-0000-0000-0000000bd004' from quotation_requests where customer_name = 'BD Walk-in'), 'BDM logged an enquiry');

-- Team attendance (view only), no leave approval; others can still give work to the BDM
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd004');
select pg_temp.ok(can_view_team_attendance(), 'BDM sees team attendance');
select pg_temp.ok(not leave_reviewer(), 'BDM does not approve leave');
select pg_temp.ok(allocation_refusal() like 'A Business Development Manager%', 'refusal text');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000bd002');
insert into tasks (title, assigned_to) values ('Sr to BDM', '00000000-0000-0000-0000-0000000bd004');
commit;

select 'ALL BDM CHECKS PASSED';

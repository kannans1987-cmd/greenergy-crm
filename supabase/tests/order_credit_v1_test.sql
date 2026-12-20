-- Order credit: automatic "won by" on job card, trail, correction by CEO / admin manager only, wins report, banner.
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
 ('00000000-0000-0000-0000-00000000e701', 'oc-ceo@gss.test', now(), '{"full_name":"OC CEO"}'),
 ('00000000-0000-0000-0000-00000000e702', 'oc-mgr@gss.test', now(), '{"full_name":"OC Manager"}'),
 ('00000000-0000-0000-0000-00000000e703', 'oc-bde@gss.test', now(), '{"full_name":"OC Sales"}'),
 ('00000000-0000-0000-0000-00000000e704', 'oc-eng@gss.test', now(), '{"full_name":"OC Engineer"}'),
 ('00000000-0000-0000-0000-00000000e705', 'oc-fu@gss.test',  now(), '{"full_name":"OC Closer"}');
update profiles set status = 'active' where email like 'oc-%@gss.test';
update profiles set role = 'admin' where email = 'oc-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'oc-mgr@gss.test';

-- Sales logs and prepares a quotation; the closer follows it up
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e703');
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source)
values ('10000000-0000-0000-0000-00000000e001', 'Cust One', '9000000001', 'domestic', 'ongrid', 'puducherry', 'drafted', 3, 200000, 'phone');
commit;
insert into quotation_follow_ups (quotation_id, notes, created_by, created_by_name) values
 ('10000000-0000-0000-0000-00000000e001', 'Called', '00000000-0000-0000-0000-00000000e705', 'OC Closer'),
 ('10000000-0000-0000-0000-00000000e001', 'Visited, agreed', '00000000-0000-0000-0000-00000000e705', 'OC Closer'),
 ('10000000-0000-0000-0000-00000000e001', 'Sent details', '00000000-0000-0000-0000-00000000e703', 'OC Sales');
update quotation_requests set assigned_engineer_id = '00000000-0000-0000-0000-00000000e704', status = 'customer_accepted', lead_temperature = 'hot',
       accepted_via = 'staff', accepted_by_name = 'Cust One'
 where id = '10000000-0000-0000-0000-00000000e001';
select pg_temp.ok(not exists (select 1 from order_credits where quotation_id = '10000000-0000-0000-0000-00000000e001'), 'no credit before job card');

-- job card → automatic credit to the person with most follow-ups (no follow-up person set)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e702');
select convert_quotation_to_project('10000000-0000-0000-0000-00000000e001');
commit;
select pg_temp.ok((select won_by = '00000000-0000-0000-0000-00000000e705' and lead_by = '00000000-0000-0000-0000-00000000e703' and auto
                     from order_credits where quotation_id = '10000000-0000-0000-0000-00000000e001'), 'auto credit: closer won, sales brought lead');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000e705' and type = 'order_won'), 'closer told');

-- engineer (staff) sees trail and report, cannot change credit
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e704');
select pg_temp.ok((select count(*) = 1 from order_credits), 'staff can read credits');
select pg_temp.fails($f$select set_order_credit('10000000-0000-0000-0000-00000000e001', auth.uid(), null, 'I did the site visit')$f$, 'staff cannot change credit');
select pg_temp.fails($f$update order_credits set won_by = auth.uid()$f$ || '; select pg_temp.ok((select won_by <> auth.uid() from order_credits), ''x'')', 'direct update');
select pg_temp.ok((order_wins(ist_today() - 1, ist_today()) -> 'people' -> 0 ->> 'name') = 'OC Closer', 'closer tops the report');
select pg_temp.ok((order_wins(ist_today() - 1, ist_today()) -> 'people' -> 0 ->> 'value') is null, 'value hidden from staff');
select pg_temp.ok((select (x->>'site_visits')::int = 1 from jsonb_array_elements(order_wins(ist_today() - 1, ist_today()) -> 'people') x where x->>'name' = 'OC Engineer'), 'engineer site visit counted');
select pg_temp.ok((select (x->>'follow_ups')::int = 1 and (x->>'leads')::int = 1 from jsonb_array_elements(order_wins(ist_today() - 1, ist_today()) -> 'people') x where x->>'name' = 'OC Sales'), 'sales lead and follow-up counted');
select pg_temp.ok(business_target() -> 'jobs' -> 0 ->> 'won_by' = 'OC Closer', 'banner shows who won');
select pg_temp.ok(business_target() -> 'leaders' -> 0 ->> 'name' = 'OC Closer', 'banner leaders');
commit;

-- trail for someone who can open the quotation (manager)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e702');
select pg_temp.ok(order_trail('10000000-0000-0000-0000-00000000e001') -> 'credit' ->> 'won_by_name' = 'OC Closer', 'trail credit');
select pg_temp.ok((select x->>'detail' like '%OC Closer ×2%' from jsonb_array_elements(order_trail('10000000-0000-0000-0000-00000000e001') -> 'steps') x where x->>'step' = 'follow_up'), 'trail follow-up counts');
select pg_temp.ok((select x->>'who' = 'OC Engineer' from jsonb_array_elements(order_trail('10000000-0000-0000-0000-00000000e001') -> 'steps') x where x->>'step' = 'site_visit'), 'trail site visit');
select pg_temp.ok((select x->>'who' = 'OC Manager' from jsonb_array_elements(order_trail('10000000-0000-0000-0000-00000000e001') -> 'steps') x where x->>'step' = 'job_card'), 'trail job card');
select pg_temp.ok(jsonb_array_length(order_trail('10000000-0000-0000-0000-00000000e001') -> 'people') >= 3, 'trail people');
select pg_temp.ok((order_wins(ist_today() - 1, ist_today()) -> 'people' -> 0 ->> 'value')::numeric = 200000, 'manager sees value');
-- admin manager corrects the credit
select pg_temp.fails($f$select set_order_credit('10000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e703', null, '')$f$, 'reason needed');
select set_order_credit('10000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e703', '00000000-0000-0000-0000-00000000e703', 'Closed it at the customer meeting');
commit;
select pg_temp.ok((select won_by = '00000000-0000-0000-0000-00000000e703' and not auto and note like 'Closed%' from order_credits), 'credit corrected');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000e703' and type = 'order_won'), 'new winner told');
select pg_temp.ok((select count(*) = 1 from audit_log where action_type = 'order_credit'), 'audit');

-- quotation without a job card cannot be credited
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status)
values ('10000000-0000-0000-0000-00000000e002', 'Cust Two', '9000000002', 'domestic', 'ongrid', 'puducherry', 'drafted');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e701');
select pg_temp.fails($f$select set_order_credit('10000000-0000-0000-0000-00000000e002', '00000000-0000-0000-0000-00000000e703', null, 'Early credit')$f$, 'no job card yet');
commit;

select 'order_credit_v1_test PASSED';

-- Order credit v2: why the auto credit, bulk re-credit (managers only), closer chosen at job card.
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
 ('00000000-0000-0000-0000-00000000f701', 'o2-ceo@gss.test', now(), '{"full_name":"O2 CEO"}'),
 ('00000000-0000-0000-0000-00000000f703', 'o2-fu@gss.test',  now(), '{"full_name":"O2 FollowUp"}'),
 ('00000000-0000-0000-0000-00000000f704', 'o2-bdm@gss.test', now(), '{"full_name":"O2 Real Closer"}');
update profiles set status = 'active' where email like 'o2-%@gss.test';
update profiles set role = 'admin' where email = 'o2-ceo@gss.test';

-- three accepted, HOT quotations, all with the same follow-up person
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source,
                                follow_up_manager_id, lead_temperature, accepted_via, accepted_by_name)
select ('20000000-0000-0000-0000-00000000f00' || i)::uuid, 'Cust ' || i, '900000010' || i, 'domestic', 'ongrid', 'puducherry', 'customer_accepted', 3, 200000, 'phone',
       '00000000-0000-0000-0000-00000000f703', 'hot', 'staff', 'Cust ' || i
  from generate_series(1, 3) i;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f701');
-- suggestion and reason
select pg_temp.ok(order_credit_suggest('20000000-0000-0000-0000-00000000f001') ->> 'name' = 'O2 FollowUp', 'suggest = follow-up person');
select pg_temp.ok(order_credit_suggest('20000000-0000-0000-0000-00000000f001') ->> 'reason' = 'follow-up person on the quotation', 'suggest reason');
-- 1 and 2: automatic (old route and null choice); 3: the real closer chosen at job card
select convert_quotation_to_project('20000000-0000-0000-0000-00000000f001');
select convert_quotation_with_credit('20000000-0000-0000-0000-00000000f002', null);
select convert_quotation_with_credit('20000000-0000-0000-0000-00000000f003', '00000000-0000-0000-0000-00000000f704');
commit;
select pg_temp.ok((select count(*) = 3 from quotation_requests where id::text like '20000000-%' and project_id is not null), 'three job cards');
select pg_temp.ok((select count(*) = 2 from order_credits where quotation_id::text like '20000000-%' and won_by = '00000000-0000-0000-0000-00000000f703' and auto), 'two auto credits');
select pg_temp.ok((select won_by = '00000000-0000-0000-0000-00000000f704' and not auto and note like 'Chosen when%' from order_credits where quotation_id = '20000000-0000-0000-0000-00000000f003'), 'chosen closer kept');
select pg_temp.ok((select count(*) = 2 from notifications where user_id = '00000000-0000-0000-0000-00000000f703' and type = 'order_won'), 'follow-up told only for his 2');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000f704' and type = 'order_won'), 'real closer told');
select pg_temp.ok((select count(*) = 1 from audit_log where action_type = 'order_credit' and description like '%chosen at job card%'), 'choice audited');

-- staff cannot re-credit; why shown to everyone, can_edit only for managers
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f703');
select pg_temp.fails($f$select set_order_credits_bulk(array['20000000-0000-0000-0000-00000000f001'::uuid], auth.uid(), 'mine')$f$, 'staff bulk refused');
select pg_temp.fails($f$select convert_quotation_with_credit('20000000-0000-0000-0000-00000000f001', auth.uid())$f$, 'staff convert refused');
select pg_temp.ok(not (order_wins(ist_today() - 1, ist_today()) ->> 'can_edit')::boolean, 'staff cannot edit');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f701');
select pg_temp.ok((order_wins(ist_today() - 1, ist_today()) ->> 'can_edit')::boolean, 'CEO can edit');
select pg_temp.ok((select x->>'why' = 'follow-up person on the quotation' and x->>'won_by_id' = '00000000-0000-0000-0000-00000000f703'
                     from jsonb_array_elements(order_wins(ist_today() - 1, ist_today()) -> 'orders') x where x->>'customer' = 'Cust 1'), 'why shown');
select pg_temp.fails($f$select set_order_credits_bulk(array['20000000-0000-0000-0000-00000000f001'::uuid], '00000000-0000-0000-0000-00000000f704', '')$f$, 'reason needed');
select pg_temp.fails($f$select set_order_credits_bulk('{}'::uuid[], '00000000-0000-0000-0000-00000000f704', 'nothing')$f$, 'empty list refused');
select pg_temp.ok(set_order_credits_bulk(array['20000000-0000-0000-0000-00000000f001', '20000000-0000-0000-0000-00000000f002', '20000000-0000-0000-0000-00000000f003']::uuid[],
                  '00000000-0000-0000-0000-00000000f704', 'Closed by the BDM') = 2, 'bulk re-credits 2 (third already right)');
commit;
select pg_temp.ok((select count(*) = 3 from order_credits where quotation_id::text like '20000000-%' and won_by = '00000000-0000-0000-0000-00000000f704'), 'all three now the real closer');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-00000000f704' and title like '%2 orders credited%'), 'one bulk alert');
select pg_temp.ok((select count(*) = 3 from audit_log where action_type = 'order_credit'), 'each change audited');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f701');
select pg_temp.ok(business_target() -> 'leaders' -> 0 ->> 'name' = 'O2 Real Closer', 'banner leaderboard follows');
select pg_temp.ok((select count(*) = 0 from jsonb_array_elements(business_target() -> 'leaders') x where x->>'name' = 'O2 FollowUp'), 'follow-up person no longer a winner');
commit;

select 'order_credit_v2_test PASSED';

-- Weighted forecast, KPIs / velocity and the weekly pipeline review.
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
 ('00000000-0000-0000-0000-00000000a901', 'pf-ceo@gss.test', now(), '{"full_name":"PF CEO"}'),
 ('00000000-0000-0000-0000-00000000a902', 'pf-mgr@gss.test', now(), '{"full_name":"PF Manager"}'),
 ('00000000-0000-0000-0000-00000000a903', 'pf-bde@gss.test', now(), '{"full_name":"PF Sales"}'),
 ('00000000-0000-0000-0000-00000000a904', 'pf-oth@gss.test', now(), '{"full_name":"PF Other"}'),
 ('00000000-0000-0000-0000-00000000a905', 'pf-bdm@gss.test', now(), '{"full_name":"PF BDM"}'),
 ('00000000-0000-0000-0000-00000000a906', 'pf-fu@gss.test',  now(), '{"full_name":"PF Closer"}');
update profiles set status = 'active' where email like 'pf-%@gss.test';
update profiles set role = 'admin' where email = 'pf-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'pf-mgr@gss.test';
update profiles set allocation_level = 'bdm' where email = 'pf-bdm@gss.test';

insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, source, assigned_sales_id,
                                admin_capacity_kw, required_capacity_kw, admin_system_cost, admin_total_cost, next_follow_up_date, created_at, converted_at, lost_reason_code) values
 ('10000000-0000-0000-0000-00000000a001', 'Deal A', '9000000901', 'domestic',   'ongrid', 'puducherry', 'drafted',          'phone',   '00000000-0000-0000-0000-00000000a903', 3, null, 150000, null,   null, now(), null, null),
 ('10000000-0000-0000-0000-00000000a002', 'Deal B', '9000000902', 'commercial', 'ongrid', 'puducherry', 'sent_to_customer', 'website', '00000000-0000-0000-0000-00000000a903', 2, null, null,   108900, ist_today() - 1, now(), null, null),
 ('10000000-0000-0000-0000-00000000a003', 'Deal C', '9000000903', 'domestic',   'ongrid', 'puducherry', 'new',              'phone',   '00000000-0000-0000-0000-00000000a903', null, 2, null, null,  null, now() - interval '5 days', null, null),
 ('10000000-0000-0000-0000-00000000a004', 'Deal D', '9000000904', 'domestic',   'ongrid', 'puducherry', 'approved',         'referral','00000000-0000-0000-0000-00000000a903', 3, null, 150000, null,   null, now(), null, null),
 ('10000000-0000-0000-0000-00000000a005', 'Won W',  '9000000905', 'domestic',   'ongrid', 'puducherry', 'project_created',  'phone',   '00000000-0000-0000-0000-00000000a903', 4, null, 200000, null,   null, now() - interval '22 days', now() - interval '2 days', null),
 ('10000000-0000-0000-0000-00000000a006', 'Lost L', '9000000906', 'domestic',   'ongrid', 'puducherry', 'cancelled',        'website', '00000000-0000-0000-0000-00000000a903', 3, null, 150000, null,   null, now() - interval '10 days', null, 'price_high');
insert into quotation_status_history (quotation_id, from_status, to_status, changed_by_name, created_at)
values ('10000000-0000-0000-0000-00000000a006', 'sent_to_customer', 'cancelled', 'PF Sales', now() - interval '1 day');

-- values ex-GST and stage chances
select pg_temp.ok((select deal_value(q) = 150000 and deal_prob(q) = 25 and not deal_value_estimated(q) from quotation_requests q where id = '10000000-0000-0000-0000-00000000a001'), 'A: pre-GST value, preparing 25%');
select pg_temp.ok((select deal_value(q) = 100000 and deal_prob(q) = 45 from quotation_requests q where id = '10000000-0000-0000-0000-00000000a002'), 'B: total ÷ 1.089, with customer 45%');
select pg_temp.ok((select deal_value(q) = 110000 and deal_value_estimated(q) and deal_prob(q) = 5 from quotation_requests q where id = '10000000-0000-0000-0000-00000000a003'), 'C: estimated from kW');
select pg_temp.ok((select deal_prob(q) = 100 from quotation_requests q where id = '10000000-0000-0000-0000-00000000a005'), 'won = 100%');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a903');
select pg_temp.fails($f$update quotation_requests set expected_close_date = ist_today() + 3 where id = '10000000-0000-0000-0000-00000000a001'$f$, 'direct close-date edit');
select pg_temp.ok((set_deal_forecast('10000000-0000-0000-0000-00000000a001', ist_today() + 10) ->> 'slips')::int = 0, 'set close date');
select pg_temp.ok((set_deal_forecast('10000000-0000-0000-0000-00000000a001', ist_today() + 20) ->> 'slips')::int = 1, 'later date = slip');
select pg_temp.fails($f$select set_deal_forecast('10000000-0000-0000-0000-00000000a001', ist_today() - 1)$f$, 'past date');
select pg_temp.fails($f$select set_deal_forecast('10000000-0000-0000-0000-00000000a001', ist_today() + 20, 60)$f$, 'override needs reason');
select pg_temp.ok((set_deal_forecast('10000000-0000-0000-0000-00000000a001', ist_today() + 20, 60, 'Customer paid token advance') ->> 'weighted')::numeric = 90000, 'override 60% → weighted 90000');
select pg_temp.fails($f$select set_deal_forecast('10000000-0000-0000-0000-00000000a005', ist_today() + 5)$f$, 'closed deal');
-- plain staff do not see the forecast
select pg_temp.fails($f$select sales_forecast()$f$, 'staff forecast');
select pg_temp.fails($f$select pipeline_review()$f$, 'staff review');
commit;

-- the follow-up person shares (close date filled in), and can set the forecast and the checklist
update quotation_requests set follow_up_manager_id = '00000000-0000-0000-0000-00000000a906' where id = '10000000-0000-0000-0000-00000000a004';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a906');
update quotation_requests set status = 'sent_to_customer' where id = '10000000-0000-0000-0000-00000000a004';
select pg_temp.ok((select expected_close_date = ist_today() + 30 from quotation_requests where id = '10000000-0000-0000-0000-00000000a004'), 'share → close date +30');
select pg_temp.ok((set_deal_forecast('10000000-0000-0000-0000-00000000a004', ist_today() + 30) ->> 'slips')::int = 0, 'follow-up person sets forecast');
select pg_temp.ok((save_qualification('10000000-0000-0000-0000-00000000a004', '{"budget":"fits"}') ->> 'score')::int = 15, 'follow-up person saves checklist');
select pg_temp.fails($f$update quotation_requests set admin_system_cost = 1 where id = '10000000-0000-0000-0000-00000000a004'$f$, 'follow-up person still cannot change the price');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a904');
select pg_temp.fails($f$select set_deal_forecast('10000000-0000-0000-0000-00000000a002', ist_today() + 5)$f$, 'outsider forecast');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a902');
select pg_temp.ok((sales_forecast() -> 'totals' ->> 'n')::int = 4, '4 open deals');
-- A 90000 + B 45000 + C 5500 + D 150000×45% 67500 = 208000
select pg_temp.ok((sales_forecast() -> 'totals' ->> 'weighted')::numeric = 208000, 'weighted total');
select pg_temp.ok((sales_forecast() -> 'no_date' ->> 'n')::int = 2, 'B and C have no close date');
select pg_temp.ok((select (x->>'weighted')::numeric >= 90000 from jsonb_array_elements(sales_forecast(4) -> 'months') x
                    where (x->>'month')::date = date_trunc('month', ist_today() + 20)::date), 'A in its close month');
select pg_temp.ok((select (x->>'rate')::int = 50 from jsonb_array_elements(sales_forecast() -> 'calibration' -> 'stages') x where x->>'stage' = 'with_customer'), 'calibration: 1 of 2 won after quotation');
select pg_temp.ok(not (sales_forecast() -> 'calibration' ->> 'ready')::boolean, 'not enough history yet');
-- review
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pipeline_review() -> 'overdue') x where x->>'customer' = 'Deal B'), 'B follow-up overdue');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pipeline_review() -> 'stale') x where x->>'customer' = 'Deal C'), 'C stale (5 days as enquiry)');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pipeline_review() -> 'losses') x where x->>'reason' = 'price_high'), 'new loss with reason');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pipeline_review() -> 'wins') x where x->>'customer' = 'Won W'), 'win this week');
select pg_temp.ok((select count(*) = 1 from jsonb_array_elements(pipeline_review() -> 'no_date') x where x->>'customer' = 'Deal B'), 'with customer, no close date');
select pg_temp.fails($f$select save_pipeline_review(ist_today(), 'ok')$f$, 'review needs notes');
select save_pipeline_review(ist_today(), 'Push Deal B this week; C needs a site visit.');
select pg_temp.ok(pipeline_review() -> 'review' ->> 'done_by_name' = 'PF Manager', 'review recorded');
select pg_temp.fails($f$select set_forecast_settings(forecast_cfg()->'probs', forecast_cfg()->'stale_days', 30, 55000)$f$, 'manager cannot change chances');
commit;

-- the BDM sees KPIs: 1 won, 1 lost → 50%; ₹/kW 50000; cycle 20 days; velocity = 4 × 200000 × 0.5 ÷ 20 = 20000/day
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a905');
select pg_temp.ok((sales_kpis(ist_today() - 30, ist_today()) ->> 'win_rate')::numeric = 50, 'win rate');
select pg_temp.ok((sales_kpis(ist_today() - 30, ist_today()) ->> 'per_kw')::numeric = 50000, '₹/kW');
select pg_temp.ok((sales_kpis(ist_today() - 30, ist_today()) ->> 'avg_cycle')::numeric = 20, 'cycle days');
select pg_temp.ok((sales_kpis(ist_today() - 30, ist_today()) ->> 'velocity_day')::numeric = 20000, 'velocity');
select pg_temp.ok((select (x->>'won')::int = 1 from jsonb_array_elements(sales_kpis(ist_today() - 30, ist_today()) -> 'by_source') x where x->>'source' = 'phone'), 'by source');
select pg_temp.ok((sales_kpis(ist_today() - 30, ist_today()) -> 'people' -> 0 ->> 'name') = 'PF Sales', 'per person');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000a901');
select set_forecast_settings(jsonb_set(forecast_cfg()->'probs', '{with_customer}', '50'), forecast_cfg()->'stale_days', 21, 60000, true);
select pg_temp.ok((forecast_cfg()->'probs'->>'with_customer')::int = 50 and forecast_cfg()->>'calibrated_at' is not null, 'CEO sets chances');
select pg_temp.fails($f$select set_forecast_settings(jsonb_set(forecast_cfg()->'probs', '{ceo}', '150'), forecast_cfg()->'stale_days', 21, 60000)$f$, 'bad chance');
commit;

select 'PASSED' as result;

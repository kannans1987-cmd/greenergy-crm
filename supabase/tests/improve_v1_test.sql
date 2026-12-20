-- Kaizen (PDCA), RACI and the Theory of Constraints bottleneck finder (improve_v1.sql).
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

-- k1 CEO · k2 Project Manager · k3 technician · k4 store keeper · k5 BDM
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000e801', 'kz-ceo@gss.test',   now(), '{"full_name":"KZ CEO"}'),
 ('00000000-0000-0000-0000-00000000e802', 'kz-pm@gss.test',    now(), '{"full_name":"KZ PM"}'),
 ('00000000-0000-0000-0000-00000000e803', 'kz-tech@gss.test',  now(), '{"full_name":"KZ Tech"}'),
 ('00000000-0000-0000-0000-00000000e804', 'kz-store@gss.test', now(), '{"full_name":"KZ Store"}'),
 ('00000000-0000-0000-0000-00000000e805', 'kz-bdm@gss.test',   now(), '{"full_name":"KZ BDM"}');
update profiles set status = 'active' where email like 'kz-%@gss.test';
update profiles set role = 'admin' where email = 'kz-ceo@gss.test';
update profiles set allocation_level = 'project' where email = 'kz-pm@gss.test';
update profiles set designation = 'Technician' where email = 'kz-tech@gss.test';
update profiles set designation = 'Store Keeper' where email = 'kz-store@gss.test';
update profiles set allocation_level = 'bdm' where email = 'kz-bdm@gss.test';

-- ═══ Kaizen ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.fails($f$select submit_kaizen('Kit', 'Crimping tool missing at sites', 'Keep one MC4 crimper in every site kit', 'project', 'time', 0, 'low', null, null, null)$f$, 'title too short');
select pg_temp.fails($f$select submit_kaizen('Crimper in every kit', 'Crimping tool missing at sites', 'Keep one MC4 crimper in every site kit', 'nowhere', 'time', 0, 'low', null, null, null)$f$, 'bad area');
select submit_kaizen('Crimper in every site kit', 'Crew waits for the crimping tool at sites', 'Keep one MC4 crimper in every site kit', 'project', 'time', 3000, 'low', 'delivery:panel_installation', 'exploit', null);
commit;
create temp table kz as select id from kaizen_ideas where title = 'Crimper in every site kit';
grant select on kz to authenticated;
select pg_temp.ok((select kz_number like 'KZ-%' and status = 'submitted' and raised_by_name = 'KZ Tech' from kaizen_ideas where id = (select id from kz)), 'idea submitted with a KZ number');
select pg_temp.ok((select count(*) >= 1 from notifications where type = 'kaizen' and user_id = '00000000-0000-0000-0000-00000000e801'), 'CEO told about the new idea');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.fails($f$select vote_kaizen((select id from kz))$f$, 'vote for own idea');
select pg_temp.fails($f$select review_kaizen((select id from kz), 'plan', '00000000-0000-0000-0000-00000000e803', ist_today(), 'Buy 4 crimpers and add to kit list', null)$f$, 'technician reviews ideas');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e804');
select pg_temp.ok(vote_kaizen((select id from kz)) = 1, 'store votes');
select pg_temp.ok(vote_kaizen((select id from kz)) = 0, 'vote toggles off');
select pg_temp.ok(vote_kaizen((select id from kz)) = 1, 'vote again');
select pg_temp.ok((select (x ->> 'my_vote')::boolean and (x ->> 'votes')::int = 1 from jsonb_array_elements(kaizen_list('active')) x where x ->> 'id' = (select id::text from kz)), 'list shows my vote');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e802');
select pg_temp.fails($f$select review_kaizen((select id from kz), 'rejected', null, null, null, '')$f$, 'reject without a reason');
select pg_temp.fails($f$select review_kaizen((select id from kz), 'plan', null, ist_today(), 'Buy 4 crimpers and add to kit list', null)$f$, 'plan without an owner');
select pg_temp.fails($f$select review_kaizen((select id from kz), 'plan', '00000000-0000-0000-0000-00000000e803', ist_today() - 1, 'Buy 4 crimpers and add to kit list', null)$f$, 'due date in the past');
select review_kaizen((select id from kz), 'plan', '00000000-0000-0000-0000-00000000e803', ist_today() + 7, 'Buy 4 crimpers and add to kit list', 'Good one');
select pg_temp.fails($f$select review_kaizen((select id from kz), 'parked', null, null, null, null)$f$, 'decide twice');
commit;
select pg_temp.ok((select status = 'plan' and owner_id = '00000000-0000-0000-0000-00000000e803' and decided_by_name = 'KZ PM' from kaizen_ideas where id = (select id from kz)), 'planned with owner');
select pg_temp.ok((select count(*) = 1 from notifications where type = 'kaizen' and user_id = '00000000-0000-0000-0000-00000000e803' and title like '%for you to carry out%'), 'owner told');

-- DO → CHECK (not effective) → ACT sends it back → second cycle → done
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e804');
select pg_temp.fails($f$select kaizen_step((select id from kz), 'do', 'Bought crimpers', null, null)$f$, 'not the owner, not a planner');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.fails($f$select kaizen_step((select id from kz), 'check', 'Worked', true, 0)$f$, 'check before do');
select kaizen_step((select id from kz), 'do', 'Bought 4 crimpers, added to two kits', null, null);
select pg_temp.fails($f$select kaizen_step((select id from kz), 'check', 'Worked', null, 0)$f$, 'check without saying if it worked');
select kaizen_step((select id from kz), 'check', 'Crimpers went missing again in a week', false, 0);
select pg_temp.fails($f$select kaizen_step((select id from kz), 'act', 'Make it standard', null, null)$f$, 'owner (not planner) closes it');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e802');
select kaizen_step((select id from kz), 'act', 'Tie the crimper to the kit box and add it to the dispatch checklist', null, null);
commit;
select pg_temp.ok((select status = 'plan' and cycle = 2 and do_note is null and effective is null from kaizen_ideas where id = (select id from kz)), 'not effective: back to plan, cycle 2');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select kaizen_step((select id from kz), 'do', 'Crimper chained to every kit box', null, null);
select kaizen_step((select id from kz), 'check', 'No waiting for tools on 6 jobs', true, 5000);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e802');
select pg_temp.fails($f$select kaizen_step((select id from kz), 'act', '', null, null)$f$, 'standardise without saying how');
select kaizen_step((select id from kz), 'act', 'Added to the store dispatch checklist', null, null);
commit;
select pg_temp.ok((select status = 'done' and done_at is not null and actual_saving = 5000 from kaizen_ideas where id = (select id from kz)), 'done and standardised');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e805');
select pg_temp.fails($f$select vote_kaizen((select id from kz))$f$, 'vote on a finished idea');
select pg_temp.ok((kaizen_stats(90) ->> 'saving_month')::numeric = 5000 and (kaizen_stats(90) ->> 'done')::int = 1, 'stats: saving and done');
select pg_temp.ok(jsonb_array_length(kaizen_list('active')) = 0 and jsonb_array_length(kaizen_list('all')) = 1, 'list filters');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.ok(jsonb_array_length(kaizen_list('mine')) = 1, 'mine');
commit;

-- ═══ RACI ═══
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.ok((select count(*) >= 16 from jsonb_array_elements(raci_matrix() -> 'processes')), 'default processes');
select pg_temp.ok((select count(*) = 0 from jsonb_array_elements(raci_matrix() -> 'processes') p where jsonb_array_length(p -> 'issues') > 0), 'defaults have exactly one A and an R');
select pg_temp.ok(raci_matrix() -> 'my_positions' ? 'crew', 'technician holds the crew position');
select pg_temp.ok((select p -> 'mine' ? 'R' from jsonb_array_elements(raci_matrix() -> 'processes') p where p ->> 'code' = 'install'), 'my responsibility: installation R');
select pg_temp.ok((select x -> 'holders' ? 'KZ Store' from jsonb_array_elements(raci_matrix() -> 'positions') x where x ->> 'key' = 'store'), 'store keeper listed under Store & purchase');
select pg_temp.ok((select x -> 'holders' ? 'KZ PM' from jsonb_array_elements(raci_matrix() -> 'positions') x where x ->> 'key' = 'pm'), 'PM by allocation level');
select pg_temp.ok((select x -> 'holders' ? 'KZ CEO' from jsonb_array_elements(raci_matrix() -> 'positions') x where x ->> 'key' = 'ceo'), 'CEO position');
select pg_temp.ok(not (raci_matrix() ->> 'can_edit')::boolean, 'staff cannot edit');
select pg_temp.fails($f$select set_raci_cell((select id from raci_processes where code = 'install'), 'crew', 'A')$f$, 'technician edits RACI');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e801');
select set_raci_cell((select id from raci_processes where code = 'install'), 'crew', 'A');
select pg_temp.ok((select p -> 'issues' ? 'many_a' from jsonb_array_elements(raci_matrix() -> 'processes') p where p ->> 'code' = 'install'), 'two A flagged');
select set_raci_cell((select id from raci_processes where code = 'install'), 'crew', 'R');
select pg_temp.fails($f$select set_raci_cell((select id from raci_processes where code = 'install'), 'nobody', 'R')$f$, 'unknown position');
select pg_temp.fails($f$select set_raci_cell((select id from raci_processes where code = 'install'), 'crew', 'X')$f$, 'bad letter');
select set_raci_cell((select id from raci_processes where code = 'hr'), 'office', null);
select pg_temp.ok((select p -> 'issues' ? 'no_r' from jsonb_array_elements(raci_matrix() -> 'processes') p where p ->> 'code' = 'hr'), 'nobody R flagged');
select set_raci_cell((select id from raci_processes where code = 'hr'), 'office', 'R');
select save_raci_process(null, 'Customer complaints', 'service', null, true, null);
select pg_temp.ok((select p -> 'issues' ? 'no_a' from jsonb_array_elements(raci_matrix() -> 'processes') p where p ->> 'name' = 'Customer complaints'), 'new process needs an A');
select pg_temp.fails($f$select set_raci_positions('[{"key":"crew","label":"Crew","match":"("}]')$f$, 'bad designation pattern');
select pg_temp.fails($f$select set_raci_positions('[{"key":"crew","label":"Crew"},{"key":"crew","label":"Crew 2"}]')$f$, 'duplicate keys');
select set_raci_positions(raci_matrix() -> 'positions');
select pg_temp.ok((select count(*) = 10 from business_settings, jsonb_array_elements(data -> 'positions') x where key = 'raci' and not x ? 'holders'), 'positions saved without the holder lists');
commit;

-- ═══ Theory of Constraints ═══
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source, lead_temperature, accepted_via, accepted_by_name)
values ('10000000-0000-0000-0000-00000000e001', 'TOC Job Cust', '9000000081', 'commercial', 'ongrid', 'puducherry', 'customer_accepted', 5, 300000, 'phone', 'hot', 'staff', 'TOC Job Cust');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e801');
select convert_quotation_to_project('10000000-0000-0000-0000-00000000e001');
commit;
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, admin_total_cost, source, created_at)
values ('10000000-0000-0000-0000-00000000e002', 'TOC Quote Cust', '9000000082', 'commercial', 'ongrid', 'puducherry', 'drafted', 3, 180000, 'phone', now() - interval '40 days');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e803');
select pg_temp.fails($f$select toc_flow(30)$f$, 'technician sees the bottleneck finder');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e802');
select pg_temp.ok(not (toc_flow(30) ->> 'sales_visible')::boolean and (toc_flow(30) ->> 'delivery_visible')::boolean, 'PM: delivery only');
select pg_temp.ok((select sum((s ->> 'wip')::int) = 1 from jsonb_array_elements(toc_flow(30) -> 'stages') s where s ->> 'lane' = 'delivery'), 'the live job sits at one stage');
select pg_temp.ok((select count(*) = 0 from jsonb_array_elements(toc_flow(30) -> 'stages') s where s ->> 'lane' = 'sales'), 'no sales lane for the PM');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e805');
select pg_temp.ok((toc_flow(30) ->> 'sales_visible')::boolean and not (toc_flow(30) ->> 'delivery_visible')::boolean, 'BDM: sales only');
select pg_temp.ok((select (s ->> 'wip')::int >= 1 and (s ->> 'max_age')::int >= 40 from jsonb_array_elements(toc_flow(30) -> 'stages') s where s ->> 'code' = 'preparing'), 'old quotation waits in preparing');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e801');
select pg_temp.ok(toc_flow(30) -> 'constraint' ->> 'code' = 'preparing', 'the constraint is where work waited longest');
select pg_temp.ok((toc_flow(30) -> 'lane_constraint') ? 'delivery', 'delivery lane has its own constraint');
select pg_temp.ok((select count(*) >= 1 from jsonb_array_elements(toc_flow(30) -> 'kaizen') k where k ->> 'toc_ref' = 'delivery:panel_installation'), 'kaizen ideas linked to stages');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e801');
create temp table cur_stage as select s ->> 'code' code from jsonb_array_elements(toc_flow(30) -> 'stages') s where s ->> 'lane' = 'delivery' and (s ->> 'wip')::int = 1;
commit;
update project_stage_history set status = 'blocked'
 where project_id = (select id from projects where quotation_id = '10000000-0000-0000-0000-00000000e001') and stage_code = (select code from cur_stage);
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000e801');
select pg_temp.ok((select (s ->> 'blocked')::int = 1 from jsonb_array_elements(toc_flow(30) -> 'stages') s where s ->> 'code' = (select code from cur_stage)), 'blocked job counted');
commit;

select 'ALL IMPROVEMENT CHECKS PASSED';

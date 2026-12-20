-- BANT / MEDDIC qualification: scoring, who may fill it, the gate before CEO approval, history, insights.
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
 ('00000000-0000-0000-0000-00000000f801', 'ql-ceo@gss.test', now(), '{"full_name":"QL CEO"}'),
 ('00000000-0000-0000-0000-00000000f802', 'ql-mgr@gss.test', now(), '{"full_name":"QL Manager"}'),
 ('00000000-0000-0000-0000-00000000f803', 'ql-bde@gss.test', now(), '{"full_name":"QL Sales"}'),
 ('00000000-0000-0000-0000-00000000f804', 'ql-oth@gss.test', now(), '{"full_name":"QL Other"}');
update profiles set status = 'active' where email like 'ql-%@gss.test';
update profiles set role = 'admin' where email = 'ql-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'ql-mgr@gss.test';

insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, source, assigned_sales_id) values
 ('10000000-0000-0000-0000-00000000f001', 'Home One', '9000000801', 'domestic',   'ongrid', 'puducherry', 'drafted', 3,  'phone', '00000000-0000-0000-0000-00000000f803'),
 ('10000000-0000-0000-0000-00000000f002', 'Factory',  '9000000802', 'industrial', 'ongrid', 'puducherry', 'drafted', 50, 'phone', '00000000-0000-0000-0000-00000000f803'),
 ('10000000-0000-0000-0000-00000000f003', 'Big Home', '9000000803', 'domestic',   'ongrid', 'puducherry', 'drafted', 40, 'phone', '00000000-0000-0000-0000-00000000f803');

-- framework chosen from customer type and size
select pg_temp.ok(qual_default_framework('domestic', 3) = 'bant' and qual_default_framework('industrial', 5) = 'meddic'
                  and qual_default_framework('domestic', 40) = 'meddic' and qual_default_framework('institution', null) = 'meddic', 'default framework');
select pg_temp.ok((select count(*) = 8 from qual_questions where framework = 'bant'), '8 BANT questions');
select pg_temp.ok((select sum((select max((o->>'pts')::int) from jsonb_array_elements(options) o)) = 100 from qual_questions where framework = 'bant'), 'BANT adds to 100');
select pg_temp.ok((select sum((select max((o->>'pts')::int) from jsonb_array_elements(options) o)) = 100 from qual_questions where framework = 'meddic'), 'MEDDIC adds to 100');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f803');
select pg_temp.ok(qualification_form('10000000-0000-0000-0000-00000000f001') ->> 'framework' = 'bant', 'home → BANT');
select pg_temp.ok(qualification_form('10000000-0000-0000-0000-00000000f002') ->> 'framework' = 'meddic', 'factory → MEDDIC');
select pg_temp.ok((qualification_form('10000000-0000-0000-0000-00000000f001') ->> 'gate')::boolean, 'gate applies to new enquiry');
-- gate: cannot go for CEO approval unqualified
select pg_temp.fails($f$update quotation_requests set status = 'owner_approval_pending' where id = '10000000-0000-0000-0000-00000000f001'$f$, 'submit unqualified');
-- no direct writes to the score
select pg_temp.fails($f$update quotation_requests set qual_complete = true, qual_score = 100 where id = '10000000-0000-0000-0000-00000000f001'$f$, 'direct score edit');
-- partial: budget fits + own funds, plus a bad value that is dropped
select pg_temp.ok((save_qualification('10000000-0000-0000-0000-00000000f001', '{"budget":"fits","payment":"own","decider":"bogus"}', '{"budget":"₹2 lakh"}', 'Call son on Sunday') ->> 'score')::int = 25, 'partial score 25');
select pg_temp.ok((select qual_grade = 'C' and not qual_complete and qual_answers = '{"budget":"fits","payment":"own"}' and qual_notes ->> 'budget' = '₹2 lakh'
                     from quotation_requests where id = '10000000-0000-0000-0000-00000000f001'), 'partial saved, bad value dropped');
select pg_temp.fails($f$update quotation_requests set status = 'owner_approval_pending' where id = '10000000-0000-0000-0000-00000000f001'$f$, 'submit while partial');
-- staff cannot switch the checklist
select pg_temp.fails($f$select save_qualification('10000000-0000-0000-0000-00000000f001', '{}', '{}', null, 'meddic')$f$, 'staff switch to MEDDIC');
-- full: tenant raises a flag
select pg_temp.ok((save_qualification('10000000-0000-0000-0000-00000000f001',
   '{"budget":"fits","payment":"own","decider":"yes","ownership":"tenant","pain":"high","site":"ready","when":"d30","trigger":"yes"}') ->> 'score')::int = 92, 'full score 92');
select pg_temp.ok((select qual_grade = 'A' and qual_complete and qualified_at is not null and 'Tenant — landlord consent needed' = any(qual_flags)
                     from quotation_requests where id = '10000000-0000-0000-0000-00000000f001'), 'grade A, complete, flag');
update quotation_requests set status = 'owner_approval_pending' where id = '10000000-0000-0000-0000-00000000f001';
select pg_temp.ok((select status = 'owner_approval_pending' from quotation_requests where id = '10000000-0000-0000-0000-00000000f001'), 'qualified → sent for approval');
select pg_temp.ok((select count(*) = 2 from quotation_qualification_log where quotation_id = '10000000-0000-0000-0000-00000000f001'), 'two saves logged');
select pg_temp.fails($f$update quotation_qualification_log set score = 100$f$ || '; select pg_temp.ok((select max(score) < 100 from quotation_qualification_log), ''x'')', 'log edit');
-- MEDDIC with letters
select pg_temp.ok((save_qualification('10000000-0000-0000-0000-00000000f002',
   '{"metrics":"shared","economic_buyer":"identified","criteria":"partly","process":"unknown","pain":"costed","champion":"strong"}') ->> 'score')::int = 60, 'MEDDIC score 60');
select pg_temp.ok((select qual_grade = 'B' and qual_complete from quotation_requests where id = '10000000-0000-0000-0000-00000000f002'), 'competition optional');
select pg_temp.ok((qualification_form('10000000-0000-0000-0000-00000000f002') -> 'eval' -> 'letters' -> 'E' ->> 'score')::int = 10, 'letter breakdown');
commit;

-- someone not on the quotation cannot fill it
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f804');
select pg_temp.fails($f$select save_qualification('10000000-0000-0000-0000-00000000f003', '{"budget":"fits"}')$f$, 'outsider save');
commit;

-- the manager can switch; the log cannot be deleted even by the database owner
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f802');
select pg_temp.ok(save_qualification('10000000-0000-0000-0000-00000000f003', '{"budget":"fits"}', '{}', null, 'bant') ->> 'framework' = 'bant', 'manager switches big home to BANT');
select pg_temp.fails($f$select set_qualification_gate(false)$f$, 'manager cannot turn the gate off');
commit;
select pg_temp.fails($f$delete from quotation_qualification_log$f$, 'log delete');

-- the CEO is never blocked; the CEO can turn the gate off
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f801');
insert into quotation_requests (id, customer_name, mobile, consumer_type, solar_type, region, status, admin_capacity_kw, source)
values ('10000000-0000-0000-0000-00000000f004', 'CEO Lead', '9000000804', 'domestic', 'ongrid', 'puducherry', 'drafted', 3, 'phone');
update quotation_requests set status = 'owner_approval_pending' where id = '10000000-0000-0000-0000-00000000f004';
select set_qualification_gate(false);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f803');
update quotation_requests set status = 'owner_approval_pending' where id = '10000000-0000-0000-0000-00000000f003';
select pg_temp.ok((select status = 'owner_approval_pending' from quotation_requests where id = '10000000-0000-0000-0000-00000000f003'), 'gate off → submit allowed');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000f801');
select set_qualification_gate(true);
select pg_temp.ok((select x->>'win_rate' is null and (x->>'n')::int >= 1 from jsonb_array_elements(qualification_insights(ist_today() - 1, ist_today()) -> 'grades') x where x->>'grade' = 'A'), 'insights by grade');
select pg_temp.ok((qualification_insights(ist_today() - 1, ist_today()) ->> 'complete')::int >= 2, 'insights coverage');
commit;

-- a deleted quotation takes its own history with it
delete from quotation_requests where id = '10000000-0000-0000-0000-00000000f003';
select pg_temp.ok(not exists (select 1 from quotation_qualification_log where quotation_id = '10000000-0000-0000-0000-00000000f003'), 'history removed with quotation');

select 'PASSED' as result;

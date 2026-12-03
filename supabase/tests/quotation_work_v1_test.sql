-- Quotation work: who gave the site visit / quotation / follow-up, and when; earlier ones filled in.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- w01 CEO · w02 Sr Admin Manager · w03 Selvam · w04 Deviga
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000aa01', 'qw-ceo@gss.test', now(), '{"full_name":"QW CEO"}'),
 ('00000000-0000-0000-0000-00000000aa02', 'qw-sr@gss.test',  now(), '{"full_name":"QW Senior"}'),
 ('00000000-0000-0000-0000-00000000aa03', 'qw-a@gss.test',   now(), '{"full_name":"QW Selvam"}'),
 ('00000000-0000-0000-0000-00000000aa04', 'qw-b@gss.test',   now(), '{"full_name":"QW Deviga"}');
update profiles set status = 'active' where email like 'qw-%@gss.test';
update profiles set role = 'admin' where email = 'qw-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'qw-sr@gss.test';

insert into quotation_requests (id, customer_name, mobile, status, source) values
 ('aa000000-0000-0000-0000-0000000000a1', 'Chandru', '9751112498', 'new', 'phone'),
 ('aa000000-0000-0000-0000-0000000000b1', 'Old job', '9000000001', 'project_created', 'phone');

-- The CEO gives the site visit to Selvam and the quotation to Deviga
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000aa01');
update quotation_requests set assigned_engineer_id = '00000000-0000-0000-0000-00000000aa03', assigned_sales_id = '00000000-0000-0000-0000-00000000aa04'
 where id = 'aa000000-0000-0000-0000-0000000000a1';
commit;
select pg_temp.ok((select engineer_given_by = '00000000-0000-0000-0000-00000000aa01' and engineer_given_at is not null
                      and sales_given_by = '00000000-0000-0000-0000-00000000aa01' and follow_up_given_by is null
                   from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000a1'), 'CEO recorded as giver');

-- Selvam records the visit: who gave it does not change
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000aa03');
update quotation_requests set site_visit_notes = 'RCC roof, south facing' where id = 'aa000000-0000-0000-0000-0000000000a1';
select pg_temp.ok((select count(*) = 1 from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000a1'), 'Selvam sees his quotation work');
commit;
select pg_temp.ok((select engineer_given_by = '00000000-0000-0000-0000-00000000aa01' and site_visit_notes like 'RCC%'
                   from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000a1'), 'giver kept');

-- The Sr Admin Manager gives the follow-up; nobody can fake the giver
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000aa02');
update quotation_requests set follow_up_manager_id = '00000000-0000-0000-0000-00000000aa04' where id = 'aa000000-0000-0000-0000-0000000000a1';
do $t$ begin
  update quotation_requests set sales_given_by = '00000000-0000-0000-0000-00000000aa02' where id = 'aa000000-0000-0000-0000-0000000000a1';
exception when others then null; end $t$;
commit;
select pg_temp.ok((select follow_up_given_by = '00000000-0000-0000-0000-00000000aa02' and sales_given_by = '00000000-0000-0000-0000-00000000aa01'
                   from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000a1'), 'Sr recorded; giver cannot be edited');

-- Earlier allocations are filled in from the notifications (also on a quotation with a job card)
select set_config('gss.work_backfill', '1', false);
update quotation_requests set engineer_given_by = null, engineer_given_at = null, sales_given_by = null, sales_given_at = null,
       follow_up_given_by = null, follow_up_given_at = null where id = 'aa000000-0000-0000-0000-0000000000a1';
update quotation_requests set assigned_engineer_id = '00000000-0000-0000-0000-00000000aa03' where id = 'aa000000-0000-0000-0000-0000000000b1';
select set_config('gss.work_backfill', '0', false);
delete from notifications where link like '/staff/quotations/aa000000-%';   -- only the old-style ones below
insert into notifications (user_id, type, title, message, link, created_at) values
 ('00000000-0000-0000-0000-00000000aa03', 'quotation', 'Site visit given to you', 'Chandru · GSS-QT-1 · 9751112498 · by QW Senior', '/staff/quotations/aa000000-0000-0000-0000-0000000000a1', now() - interval '2 days'),
 ('00000000-0000-0000-0000-00000000aa03', 'quotation', 'Site visit given to you', 'Old job · GSS-QT-0 · by QW CEO', '/staff/quotations/aa000000-0000-0000-0000-0000000000b1', now() - interval '20 days');
\ir ../quotation_work_v1.sql
select pg_temp.ok((select engineer_given_by = '00000000-0000-0000-0000-00000000aa02' and engineer_given_at < now() - interval '1 day'
                      and sales_given_by is null and sales_given_at is not null
                   from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000a1'), 'filled in from the notification (or the enquiry date)');
select pg_temp.ok((select engineer_given_by = '00000000-0000-0000-0000-00000000aa01' and status = 'project_created'
                   from quotation_requests where id = 'aa000000-0000-0000-0000-0000000000b1'), 'job card quotation filled in too');

select 'ALL QUOTATION WORK CHECKS PASSED';

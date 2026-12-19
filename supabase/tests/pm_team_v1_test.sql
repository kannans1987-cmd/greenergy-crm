-- Project Manager gives tasks to technicians (wider designations), Jr Admin Managers and the "PM's team" the CEO ticks.
-- Since pm_everyone_v1.sql the PM also gives work to anyone else except a Sr (see pm_everyone_v1_test.sql).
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

-- d01 CEO · d02 PM · d03 Solar Technician · d04 Electrician · d05 Accountant · d06 Jr · d07 Sr · d08 Wireman
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f6d01', 'pmt-ceo@gss.test',  now(), '{"full_name":"PMT CEO"}'),
 ('00000000-0000-0000-0000-0000000f6d02', 'pmt-pm@gss.test',   now(), '{"full_name":"PMT PM"}'),
 ('00000000-0000-0000-0000-0000000f6d03', 'pmt-tech@gss.test', now(), '{"full_name":"PMT Tech"}'),
 ('00000000-0000-0000-0000-0000000f6d04', 'pmt-elec@gss.test', now(), '{"full_name":"PMT Elec"}'),
 ('00000000-0000-0000-0000-0000000f6d05', 'pmt-acc@gss.test',  now(), '{"full_name":"PMT Accounts"}'),
 ('00000000-0000-0000-0000-0000000f6d06', 'pmt-jr@gss.test',   now(), '{"full_name":"PMT Junior"}'),
 ('00000000-0000-0000-0000-0000000f6d07', 'pmt-sr@gss.test',   now(), '{"full_name":"PMT Senior"}'),
 ('00000000-0000-0000-0000-0000000f6d08', 'pmt-wire@gss.test', now(), '{"full_name":"PMT Wire"}');
update profiles set status = 'active' where email like 'pmt-%@gss.test';
update profiles set role = 'admin' where email = 'pmt-ceo@gss.test';
update profiles set allocation_level = 'project', designation = 'Project Manager' where email = 'pmt-pm@gss.test';
update profiles set designation = 'Solar Technician' where email = 'pmt-tech@gss.test';
update profiles set designation = 'Electrician' where email = 'pmt-elec@gss.test';
update profiles set designation = 'Accountant' where email = 'pmt-acc@gss.test';
update profiles set allocation_level = 'junior' where email = 'pmt-jr@gss.test';
update profiles set allocation_level = 'senior' where email = 'pmt-sr@gss.test';
update profiles set designation = 'Site Wireman' where email = 'pmt-wire@gss.test';

create or replace function pg_temp.give(who text) returns void language sql as $f$
  insert into tasks (title, assigned_to) values ('PMT task', who::uuid);
$f$;
grant execute on all functions in schema pg_temp to authenticated;
-- These checks are about who may give work to whom; working hours for field staff are tested in task_schedule_v1_test.sql
do $$ begin if exists (select 1 from pg_trigger where tgname = 'task_schedule_check') then alter table tasks disable trigger task_schedule_check; end if; end $$;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f6d02');
select pg_temp.give('00000000-0000-0000-0000-0000000f6d02');   -- self
select pg_temp.give('00000000-0000-0000-0000-0000000f6d03');   -- Solar Technician
select pg_temp.give('00000000-0000-0000-0000-0000000f6d04');   -- Electrician (new)
select pg_temp.give('00000000-0000-0000-0000-0000000f6d08');   -- Wireman (new)
select pg_temp.give('00000000-0000-0000-0000-0000000f6d06');   -- Jr
select pg_temp.fails($f$select pg_temp.give('00000000-0000-0000-0000-0000000f6d07')$f$, 'PM gives to the Sr');
update profiles set pm_team = true where id = '00000000-0000-0000-0000-0000000f6d05';   -- ignored (0 rows)
commit;
select pg_temp.ok((select count(*) = 5 from tasks where title = 'PMT task'), 'five tasks given');
select pg_temp.ok(not (select pm_team from profiles where email = 'pmt-acc@gss.test'), 'PM could not tick anyone');
select pg_temp.ok((select count(*) = 4 from notifications where title = 'New task for you' and user_id::text like '00000000-0000-0000-0000-0000000f6d0%'), 'people told (not self)');

-- The CEO ticks the accountant and the Sr into the PM's team
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f6d01');
update profiles set pm_team = true where email in ('pmt-acc@gss.test', 'pmt-sr@gss.test');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f6d02');
select pg_temp.give('00000000-0000-0000-0000-0000000f6d05');
select pg_temp.fails($f$select pg_temp.give('00000000-0000-0000-0000-0000000f6d07')$f$, 'Sr is never in the PM''s team');
select pg_temp.fails($f$update profiles set pm_team = true where id = auth.uid()$f$, 'PM changes own tick');
commit;
select pg_temp.ok((select count(*) = 6 from tasks where title = 'PMT task'), 'ticked person gets the task');

-- Jr is unchanged by the PM tick (still anyone except a Sr)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f6d06');
select pg_temp.give('00000000-0000-0000-0000-0000000f6d05');
commit;

select pg_temp.ok(is_field_crew('Site Engineer') and is_field_crew('electrician') and is_field_crew('Wire man') and not is_field_crew('Sales Executive') and not is_field_crew(null), 'designation rule');
select 'ALL PM TEAM CHECKS PASSED';

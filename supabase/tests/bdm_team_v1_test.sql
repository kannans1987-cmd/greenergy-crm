-- BDM's team by name: the CEO ticks a person; the BDM can then give them work whatever their designation.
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

-- t01 CEO · t02 BDM · t03 Office Assistant (Deviga) · t04 Jr Admin Manager (Selvam) · t05 Sr · t06 Accountant (not ticked) · t07 Sales Executive
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000b7001', 'bt-ceo@gss.test',  now(), '{"full_name":"BT CEO"}'),
 ('00000000-0000-0000-0000-0000000b7002', 'bt-bdm@gss.test',  now(), '{"full_name":"BT BDM"}'),
 ('00000000-0000-0000-0000-0000000b7003', 'bt-a@gss.test',    now(), '{"full_name":"BT Deviga"}'),
 ('00000000-0000-0000-0000-0000000b7004', 'bt-b@gss.test',    now(), '{"full_name":"BT Selvam"}'),
 ('00000000-0000-0000-0000-0000000b7005', 'bt-sr@gss.test',   now(), '{"full_name":"BT Senior"}'),
 ('00000000-0000-0000-0000-0000000b7006', 'bt-acc@gss.test',  now(), '{"full_name":"BT Accounts"}'),
 ('00000000-0000-0000-0000-0000000b7007', 'bt-sal@gss.test',  now(), '{"full_name":"BT Sales"}');
update profiles set status = 'active' where email like 'bt-%@gss.test';
update profiles set role = 'admin' where email = 'bt-ceo@gss.test';
update profiles set allocation_level = 'bdm', designation = 'Business Development Manager' where email = 'bt-bdm@gss.test';
update profiles set designation = 'Office Assistant' where email = 'bt-a@gss.test';
update profiles set allocation_level = 'junior', designation = 'Jr Admin Manager' where email = 'bt-b@gss.test';
update profiles set allocation_level = 'senior', designation = 'Sr Admin Manager' where email = 'bt-sr@gss.test';
update profiles set designation = 'Accountant' where email = 'bt-acc@gss.test';
update profiles set designation = 'Sales Executive' where email = 'bt-sal@gss.test';

-- Before the tick: refused
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7002');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000b7003')$f$, 'BDM gives Deviga work before the tick');
-- the BDM cannot tick people themselves
select pg_temp.fails($f$update profiles set bdm_team = true where id = auth.uid()$f$, 'BDM ticks self');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7003');
select pg_temp.fails($f$update profiles set bdm_team = true where id = auth.uid()$f$, 'staff ticks self');
commit;

-- The CEO ticks Deviga, Selvam (a Jr) and the Sr
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7001');
update profiles set bdm_team = true where email in ('bt-a@gss.test', 'bt-b@gss.test', 'bt-sr@gss.test');
commit;

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7002');
insert into tasks (title, assigned_to) values ('BT to Deviga', '00000000-0000-0000-0000-0000000b7003');
insert into tasks (title, assigned_to) values ('BT to Selvam', '00000000-0000-0000-0000-0000000b7004');
insert into tasks (title, assigned_to) values ('BT to Sales', '00000000-0000-0000-0000-0000000b7007');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000b7005')$f$, 'BDM gives a ticked Sr work');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000b7006')$f$, 'BDM gives an unticked accountant work');
select pg_temp.ok(allocation_refusal() like '%BDM''s team%', 'refusal text names the tick');
commit;
select pg_temp.ok((select count(*) = 3 from tasks where title like 'BT to %'), 'BDM gave three tasks');

-- Untick: refused again
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7001');
update profiles set bdm_team = false where email = 'bt-a@gss.test';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000b7002');
select pg_temp.fails($f$insert into tasks (title, assigned_to) values ('x', '00000000-0000-0000-0000-0000000b7003')$f$, 'BDM gives Deviga work after the untick');
commit;

select 'ALL BDM TEAM CHECKS PASSED';

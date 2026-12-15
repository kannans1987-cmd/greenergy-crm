-- Interns: under-18s are enrolled automatically; an intern has no manager level or special access; only the CEO changes it.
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

-- i01 CEO · i02 17-year-old helper · i03 adult · i04 Jr aged 17 · i05 16-year-old who enters own date of birth
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000f1101', 'in-ceo@gss.test', now(), '{"full_name":"IN CEO"}'),
 ('00000000-0000-0000-0000-0000000f1102', 'in-a@gss.test',   now(), '{"full_name":"IN Young"}'),
 ('00000000-0000-0000-0000-0000000f1103', 'in-b@gss.test',   now(), '{"full_name":"IN Adult"}'),
 ('00000000-0000-0000-0000-0000000f1104', 'in-c@gss.test',   now(), '{"full_name":"IN Junior"}'),
 ('00000000-0000-0000-0000-0000000f1105', 'in-d@gss.test',   now(), '{"full_name":"IN Self"}');
update profiles set status = 'active' where email like 'in-%@gss.test';
update profiles set role = 'admin' where email = 'in-ceo@gss.test';
update profiles set allocation_level = 'junior' where email = 'in-c@gss.test';
update profiles set price_access = 'prices', quotation_view = true where email = 'in-a@gss.test';

select pg_temp.ok(age_on('2009-08-03', '2026-12-15') = 17 and age_on('2008-12-15', '2026-12-15') = 18, 'age');

-- The CEO saves dates of birth
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1101');
select set_birthday('00000000-0000-0000-0000-0000000f1102', (ist_today() - interval '17 years')::date);
select set_birthday('00000000-0000-0000-0000-0000000f1103', (ist_today() - interval '30 years')::date);
select set_birthday('00000000-0000-0000-0000-0000000f1104', (ist_today() - interval '17 years')::date);
commit;
select pg_temp.ok((select intern and price_access is null and not quotation_view from profiles where email = 'in-a@gss.test'), 'under 18 → intern, access removed');
select pg_temp.ok(not (select intern from profiles where email = 'in-b@gss.test'), 'adult not an intern');
select pg_temp.ok(not (select intern from profiles where email = 'in-c@gss.test') and (select allocation_level = 'junior' from profiles where email = 'in-c@gss.test'), 'manager role kept (CEO decides)');

-- A 16-year-old enters their own date of birth: enrolled as intern though they cannot change access themselves
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1105');
select set_birthday(auth.uid(), (ist_today() - interval '16 years')::date);
select pg_temp.fails($f$update profiles set intern = false where id = auth.uid()$f$, 'intern removes own intern mark');
commit;
select pg_temp.ok((select intern from profiles where email = 'in-d@gss.test'), 'self-entered minor → intern');

-- An intern cannot be given a manager level or access; the CEO can end the internship
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1101');
update profiles set allocation_level = 'junior', invoice_access = true where email = 'in-a@gss.test';
select pg_temp.fails($f$update profiles set intern = true where email = 'in-ceo@gss.test'$f$, 'CEO as intern');
commit;
select pg_temp.ok((select allocation_level is null and not invoice_access from profiles where email = 'in-a@gss.test'), 'intern stays without level and access');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1101');
update profiles set intern = false where email = 'in-a@gss.test';
commit;
select pg_temp.ok(not (select intern from profiles where email = 'in-a@gss.test'), 'CEO ends the internship');

-- An intern cannot give work
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000f1105');
select pg_temp.ok(not can_allocate(), 'intern cannot allocate');
commit;

select 'ALL INTERN CHECKS PASSED';

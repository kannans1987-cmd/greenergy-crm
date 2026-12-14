-- Staff birthdays: who can set a date of birth, who sees the year, and the bell alerts.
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
 ('00000000-0000-0000-0000-0000000fbd01', 'bd-ceo@gss.test', now(), '{"full_name":"BD Ceo"}'),
 ('00000000-0000-0000-0000-0000000fbd02', 'bd-a@gss.test',   now(), '{"full_name":"BD Arun"}'),
 ('00000000-0000-0000-0000-0000000fbd03', 'bd-b@gss.test',   now(), '{"full_name":"BD Bala"}'),
 ('00000000-0000-0000-0000-0000000fbd04', 'bd-c@gss.test',   now(), '{"full_name":"BD Chandru"}'),
 ('00000000-0000-0000-0000-0000000fbd05', 'bd-x@gss.test',   now(), '{"full_name":"BD Gone"}');
update profiles set status = 'active' where email like 'bd-%@gss.test';
update profiles set role = 'admin' where email = 'bd-ceo@gss.test';
update profiles set designation = 'Solar Technician' where email = 'bd-a@gss.test';

-- Leap-day birthdays fall on 28 Feb in other years
select pg_temp.ok(birthday_in_year('1992-02-29', 2027) = '2027-02-28', '29 Feb in a common year');
select pg_temp.ok(birthday_in_year('1992-02-29', 2028) = '2028-02-29', '29 Feb in a leap year');
select pg_temp.ok(next_birthday('1990-01-05', '2026-12-14') = '2027-01-05', 'next birthday rolls into next year');

-- Arun enters his own date of birth (birthday today); he cannot set Bala's
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000fbd02');
select set_birthday(auth.uid(), (ist_today() - interval '30 years')::date);
select pg_temp.fails($f$select set_birthday('00000000-0000-0000-0000-0000000fbd03', '1995-01-01')$f$, 'staff sets someone else''s birthday');
select pg_temp.fails($f$select set_birthday(auth.uid(), current_date)$f$, 'a date of birth today');
select pg_temp.fails($f$insert into staff_birthdays (employee_id, date_of_birth) values (auth.uid(), '1990-01-01')$f$, 'direct insert');
commit;

-- The CEO sets Bala (in 2 days), Chandru (in 10 days) and a deactivated person (today)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000fbd01');
select set_birthday('00000000-0000-0000-0000-0000000fbd03', (ist_today() + 2 - interval '25 years')::date);
select set_birthday('00000000-0000-0000-0000-0000000fbd04', (ist_today() + 10 - interval '40 years')::date);
select set_birthday('00000000-0000-0000-0000-0000000fbd05', (ist_today() - interval '33 years')::date);
select pg_temp.ok((select count(*) = 4 from staff_birthdays where employee_id::text like '00000000-0000-0000-0000-0000000fbd0%'), 'CEO sees every date of birth');
select pg_temp.ok((select turning = 25 from upcoming_birthdays(30) where full_name = 'BD Bala'), 'CEO sees the age');
commit;
update profiles set status = 'inactive' where email = 'bd-x@gss.test';

-- A co-worker sees names and days, not the year or anyone's date of birth
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000fbd04');
select pg_temp.ok((select count(*) = 1 from staff_birthdays), 'staff sees only own date of birth');
select pg_temp.ok((select count(*) = 3 and bool_and(turning is null or employee_id = auth.uid()) from upcoming_birthdays(30) where full_name like 'BD %'), 'no ages of others; deactivated left out');
select pg_temp.ok((select days_away = 0 from upcoming_birthdays(0) where full_name = 'BD Arun'), 'today''s birthday');
select pg_temp.ok((select count(*) = 1 from upcoming_birthdays(0) where full_name like 'BD %'), 'today only');
select birthday_alerts();
select birthday_alerts();   -- second call sends nothing new
commit;

select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fbd02' and title = 'Happy birthday, BD! 🎂'), 'Arun is wished once');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fbd04'
  and title = '🎂 Birthday today: BD Arun' and message like 'Wish BD Arun (Solar Technician)%'), 'Chandru reminded once');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fbd01' and title = '🎂 Birthday today: BD Arun'), 'CEO told on the day');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fbd01' and title = '🎂 BD Bala''s birthday in 2 days'), 'CEO advance alert');
select pg_temp.ok((select count(*) = 0 from notifications where user_id = '00000000-0000-0000-0000-0000000fbd04' and title like '%BD Bala%'), 'staff get no advance alert');
select pg_temp.ok((select count(*) = 0 from notifications where title like '%BD Chandru%' or title like '%BD Gone%'), 'too far off / deactivated: no alert');

-- Arun clears his date of birth
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000fbd02');
select set_birthday(auth.uid(), null);
select pg_temp.ok((select count(*) = 0 from staff_birthdays), 'removed');
commit;

begin; set local role anon;
select pg_temp.fails($f$select * from upcoming_birthdays(30)$f$, 'anonymous list');
select pg_temp.fails($f$select birthday_alerts()$f$, 'anonymous alerts');
commit;

select 'ALL BIRTHDAY CHECKS PASSED';

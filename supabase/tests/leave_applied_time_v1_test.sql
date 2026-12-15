-- The request alert says when it was applied; a permission applied under 2 hours before it starts is "⚡ Short notice".
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

update business_settings set data = data || '{"week_off": [], "permissions_per_month": 0}' where key = 'leave';

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000fa701', 'la-ceo@gss.test', now(), '{"full_name":"LA CEO"}'),
 ('00000000-0000-0000-0000-0000000fa702', 'la-sr@gss.test',  now(), '{"full_name":"LA Senior"}'),
 ('00000000-0000-0000-0000-0000000fa703', 'la-a@gss.test',   now(), '{"full_name":"LA Staff"}');
update profiles set status = 'active', created_at = now() - interval '60 days' where email like 'la-%@gss.test';
update profiles set role = 'admin' where email = 'la-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'la-sr@gss.test';


-- A permission starting in 40 minutes, applied now (well within the day so the start stays today)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000fa703');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason)
select auth.uid(), 'permission', d::date, d::date, d::time, (d + interval '1 hour')::time, 'Bank work'
  from (select date_trunc('minute', now() at time zone 'Asia/Kolkata') + interval '40 minutes' as d) x
 where (d + interval '1 hour')::date = d::date;
-- A permission two days ahead
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason)
values (auth.uid(), 'permission', (now() at time zone 'Asia/Kolkata')::date + 2, (now() at time zone 'Asia/Kolkata')::date + 2, '16:30', '17:30', 'School meeting');
commit;

select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fa702'
  and title = 'Permission request: check and forward to the CEO' and message like 'LA Staff: % · applied __ ___, __:__ _M · School meeting'), 'normal alert with the applied time');
select pg_temp.ok((select count(*) <= 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fa702'
  and title = '⚡ Short notice · Permission request: check and forward to the CEO'
  and message ~ 'applied \d\d \w{3}, \d\d:\d\d [AP]M \(only (39|40) min before it starts\) · Bank work'), 'short-notice alert');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000fa702' and title like '⚡ Short notice%')
  or (now() at time zone 'Asia/Kolkata')::time > '22:50', 'short notice sent (skipped near midnight)');
select pg_temp.ok((select permission_notice_minutes(l) between 39 and 40 from leaves l where reason = 'Bank work')
  or (now() at time zone 'Asia/Kolkata')::time > '22:50', 'minutes before start');

select 'ALL LEAVE APPLIED TIME CHECKS PASSED';

-- Staff cancel their own approved leave / permission before it starts; CEO and Sr told; then apply again.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;
create or replace function pg_temp.d(n int) returns date language sql as $f$ select (now() at time zone 'Asia/Kolkata')::date + n $f$;
create or replace function pg_temp.n(u text, t text) returns int language sql as $f$
  select count(*)::int from notifications where user_id = u::uuid and title like t $f$;

update business_settings set data = data || '{"week_off": [], "permissions_per_month": 1}' where key = 'leave';

-- c01 CEO · c02 Sr Admin Manager · c03 Selvam · c04 other staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000cc01', 'lc-ceo@gss.test', now(), '{"full_name":"LC CEO"}'),
 ('00000000-0000-0000-0000-00000000cc02', 'lc-sr@gss.test',  now(), '{"full_name":"LC Senior"}'),
 ('00000000-0000-0000-0000-00000000cc03', 'lc-a@gss.test',   now(), '{"full_name":"LC Selvam"}'),
 ('00000000-0000-0000-0000-00000000cc04', 'lc-b@gss.test',   now(), '{"full_name":"LC Other"}');
update profiles set status = 'active', created_at = now() - interval '60 days' where email like 'lc-%@gss.test';
update profiles set role = 'admin' where email = 'lc-ceo@gss.test';
update profiles set allocation_level = 'senior' where email = 'lc-sr@gss.test';

-- Selvam: leave tomorrow, a permission in 3 days, and an old leave that already started (all approved)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc03');
insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'sick', pg_temp.d(1), pg_temp.d(1), 'Fever, doctor visit');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason) values (auth.uid(), 'permission', pg_temp.d(3), pg_temp.d(3), '10:00', '11:00', 'Bank work');
insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'sick', pg_temp.d(-1), pg_temp.d(0), 'Back pain, rest advised');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc02');
update leaves set status = 'sr_approved' where employee_id = '00000000-0000-0000-0000-00000000cc03';
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc01');
update leaves set status = 'approved' where employee_id = '00000000-0000-0000-0000-00000000cc03';
-- an absence recorded for him earlier
insert into leaves (employee_id, type, from_date, to_date, reason) values ('00000000-0000-0000-0000-00000000cc03', 'absence', pg_temp.d(-5), pg_temp.d(-5), 'Did not come, phone off');
commit;
select pg_temp.ok((select count(*) = 4 from leaves where employee_id = '00000000-0000-0000-0000-00000000cc03' and status = 'approved'), 'all approved');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc03');
select pg_temp.fails($$update leaves set status = 'cancelled' where employee_id = auth.uid() and from_date = pg_temp.d(1)$$, 'cancel without a reason', 'Say why');
select pg_temp.fails($$update leaves set status = 'cancelled', cancel_reason = 'better now' where employee_id = auth.uid() and from_date = pg_temp.d(-1)$$, 'cancel a leave that started', 'already started');
select pg_temp.fails($$update leaves set status = 'cancelled', cancel_reason = 'wrong' where employee_id = auth.uid() and type = 'absence'$$, 'cancel an absence', 'absence');
select pg_temp.fails($$update leaves set to_date = pg_temp.d(2), cancel_reason = 'x' where employee_id = auth.uid() and from_date = pg_temp.d(1)$$, 'change the dates', 'cancel an approved leave');
update leaves set status = 'cancelled', cancel_reason = 'Going on another date' where employee_id = auth.uid() and from_date = pg_temp.d(1);
update leaves set status = 'cancelled', cancel_reason = 'Bank work done online' where employee_id = auth.uid() and type = 'permission';
commit;
select pg_temp.ok((select status = 'cancelled' and cancelled_by = '00000000-0000-0000-0000-00000000cc03' and cancelled_at is not null and cancel_reason = 'Going on another date'
                   from leaves where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(1)), 'cancelled, with who / when / why');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-00000000cc01', 'Approved leave cancelled by LC Selvam') = 1
              and pg_temp.n('00000000-0000-0000-0000-00000000cc02', 'Approved leave cancelled by LC Selvam') = 1, 'CEO and Sr told');
select pg_temp.ok((select message like '%Reason: Going on another date' from notifications
                   where user_id = '00000000-0000-0000-0000-00000000cc01' and title = 'Approved leave cancelled by LC Selvam'), 'with the reason');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-00000000cc04', '%') = 0, 'other staff not told');

-- Cannot be edited or reopened afterwards; another person cannot cancel his leave
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc03');
select pg_temp.fails($$update leaves set cancel_reason = 'changed' where employee_id = auth.uid() and from_date = pg_temp.d(1)$$, 'edit the reason', null);
select pg_temp.fails($$update leaves set status = 'approved' where employee_id = auth.uid() and from_date = pg_temp.d(1)$$, 'reopen', null);
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc04');
update leaves set status = 'cancelled', cancel_reason = 'prank' where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(-1);
commit;
select pg_temp.ok((select status = 'approved' from leaves where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(-1)), 'other staff cannot cancel it');

-- He applies again: the new date and a new permission (the cancelled one no longer uses the monthly limit of 1)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc03');
insert into leaves (employee_id, type, from_date, to_date, reason) values (auth.uid(), 'sick', pg_temp.d(5), pg_temp.d(5), 'Doctor visit on the new date');
insert into leaves (employee_id, type, from_date, to_date, perm_from, perm_to, reason, cancel_reason) values (auth.uid(), 'permission', pg_temp.d(4), pg_temp.d(4), '10:00', '11:00', 'Bank work, new day', 'sneaky');
commit;
select pg_temp.ok((select status = 'pending' and cancel_reason is null from leaves where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(4)), 'new permission allowed, clean');

-- The CEO can still cancel a leave that has started
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-00000000cc01');
update leaves set status = 'cancelled', ceo_note = 'Came back early' where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(-1);
commit;
select pg_temp.ok((select status = 'cancelled' and cancelled_by = '00000000-0000-0000-0000-00000000cc01' from leaves
                   where employee_id = '00000000-0000-0000-0000-00000000cc03' and from_date = pg_temp.d(-1)), 'CEO cancels a started leave');
select pg_temp.ok(pg_temp.n('00000000-0000-0000-0000-00000000cc03', 'Leave cancelled by the CEO') = 1, 'Selvam told');

select 'ALL LEAVE CANCEL CHECKS PASSED';

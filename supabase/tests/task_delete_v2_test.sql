-- Task delete v2: the CEO sees deleted tasks for 30 days and can restore one exactly as it was.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.act(u text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
grant execute on all functions in schema pg_temp to authenticated, anon;

insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000c2c01', 'td2-ceo@gss.test', now(), '{"full_name":"TD2 CEO"}'),
 ('00000000-0000-0000-0000-0000000c2c02', 'td2-mgr@gss.test', now(), '{"full_name":"TD2 Manager"}'),
 ('00000000-0000-0000-0000-0000000c2c03', 'td2-staff@gss.test', now(), '{"full_name":"TD2 Staff"}');
update profiles set status = 'active' where email like 'td2-%@gss.test';
update profiles set role = 'admin' where email = 'td2-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'td2-mgr@gss.test';
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- The manager gives two tasks (one in progress, blocked, with notes)
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c02');
insert into tasks (id, title, assigned_to, status, priority, due_date, completion_notes, blocked, blocked_reason) values
 ('72000000-0000-0000-0000-0000000000f1', 'Wrong task', '00000000-0000-0000-0000-0000000c2c03', 'in_progress', 'high', '2026-12-20', 'half done', true, 'waiting for panels'),
 ('72000000-0000-0000-0000-0000000000f2', 'Duplicate',  '00000000-0000-0000-0000-0000000c2c03', 'pending', 'low', null, null, false, null);
commit;
update tasks set created_at = '2026-12-01 10:00+05:30', status_changed_at = '2026-12-02 10:00+05:30', started_at = '2026-12-02 10:00+05:30'
 where id = '72000000-0000-0000-0000-0000000000f1';
create temp table before_del as select * from tasks where id = '72000000-0000-0000-0000-0000000000f1';
grant select on before_del to authenticated;

-- The CEO deletes both
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c01');
delete from tasks where id::text like '72000000-%';
select pg_temp.ok((select count(*) = 2 from deleted_tasks()), 'CEO sees both deleted');
select pg_temp.ok((select assigned_to_name = 'TD2 Staff' and assigned_by_name = 'TD2 Manager' and deleted_by_name = 'TD2 CEO'
  from deleted_tasks() where title = 'Wrong task'), 'names shown');
commit;

-- Others cannot see or restore
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c02');
select pg_temp.fails($$select * from deleted_tasks()$$, 'manager lists deleted', 'Only the CEO');
select pg_temp.fails($$select restore_deleted_task((select id from audit_log limit 1))$$, 'manager restores', 'Only the CEO');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c03');
select pg_temp.fails($$select restore_deleted_task('00000000-0000-0000-0000-000000000000')$$, 'staff restores', 'Only the CEO');
commit;

delete from notifications where user_id = '00000000-0000-0000-0000-0000000c2c03';

-- The CEO restores the wrong delete: everything as it was
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c01');
select pg_temp.ok(restore_deleted_task((select audit_id from deleted_tasks() where title = 'Wrong task')) = '72000000-0000-0000-0000-0000000000f1', 'restore returns the task');
select pg_temp.fails($$select restore_deleted_task((select id from audit_log where action_type = 'task_deleted' and target_id = '72000000-0000-0000-0000-0000000000f1'))$$, 'restore twice', 'already back');
select pg_temp.ok((select count(*) = 1 from deleted_tasks()), 'restored task leaves the deleted list');
commit;
select pg_temp.ok((select t.assigned_by = b.assigned_by and t.assigned_to = b.assigned_to and t.status = b.status and t.priority = b.priority
  and t.due_date = b.due_date and t.completion_notes = b.completion_notes and t.blocked and t.blocked_reason = b.blocked_reason
  and t.created_at = b.created_at and t.status_changed_at = b.status_changed_at and t.started_at = b.started_at
  from tasks t, before_del b where t.id = b.id), 'restored exactly as it was (giver, status, notes, blocked, dates)');
select pg_temp.ok((select count(*) = 1 from notifications where user_id = '00000000-0000-0000-0000-0000000c2c03' and title = 'A removed task is back'), 'assignee told it is back');
select pg_temp.ok(not exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-0000000c2c03' and title = 'New task for you'), 'no false "new task" alert');
select pg_temp.ok(exists (select 1 from audit_log where action_type = 'task_restored' and target_id = '72000000-0000-0000-0000-0000000000f1'), 'restore logged');

-- Normal task giving still alerts
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c02');
insert into tasks (title, assigned_to) values ('Fresh task', '00000000-0000-0000-0000-0000000c2c03');
commit;
select pg_temp.ok(exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-0000000c2c03' and title = 'New task for you'), 'new task alert still sent');

-- Deleted again after restore: shows once, and can be restored again
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c01');
delete from tasks where id = '72000000-0000-0000-0000-0000000000f1';
select pg_temp.ok((select count(*) = 1 from deleted_tasks() where title = 'Wrong task'), 'shown once after a second delete');
select restore_deleted_task((select audit_id from deleted_tasks() where title = 'Wrong task'));
commit;
select pg_temp.ok(exists (select 1 from tasks where id = '72000000-0000-0000-0000-0000000000f1'), 'restored again');

-- Older than 30 days drops off the list
update audit_log set created_at = now() - interval '31 days' where action_type = 'task_deleted' and target_id = '72000000-0000-0000-0000-0000000000f2';
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000c2c01');
select pg_temp.ok((select count(*) = 0 from deleted_tasks()), 'older than 30 days not listed');
commit;

select 'ALL TASK DELETE V2 CHECKS PASSED';

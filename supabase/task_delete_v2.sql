-- Task delete v2 (11 Dec 2026): undo a wrong delete
--  * deleted_tasks(): the CEO sees the tasks deleted in the last 30 days (from the copy kept in the audit log).
--  * restore_deleted_task(audit id): the CEO puts a deleted task back exactly as it was
--    (same id, giver, person, status, dates and notes). The person doing it is told it is back.
--  * Only the CEO can do either. Deleting stays CEO-only (task_delete_v1.sql).
-- Needs task_delete_v1.sql, allocation_levels_v1.sql and kanban_v1.sql. Safe to run more than once.

-- The "new task for you" alert is not sent when a task is restored (a "task is back" alert is sent instead)
create or replace function task_assign_notify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if current_setting('gss.task_restore', true) = '1' then return new; end if;
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    insert into notifications (user_id, type, title, message, link)
      values (new.assigned_to, 'task', 'New task for you',
              new.title || coalesce(' · due ' || to_char(new.due_date, 'DD Mon'), '')
                || coalesce(' · from ' || (select full_name from profiles where id = auth.uid()), ''),
              '/staff/tasks');
  end if;
  return new;
end;$$;

-- Tasks deleted in the last p_days days that are not back yet (newest first)
create or replace function deleted_tasks(p_days int default 30)
returns table (audit_id uuid, task_id uuid, title text, status text, priority text, due_date date,
               assigned_to_name text, assigned_by_name text, deleted_by_name text, deleted_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO can see deleted tasks.'; end if;
  return query
  select d.id, (d.metadata->'task'->>'id')::uuid, d.metadata->'task'->>'title',
         d.metadata->'task'->>'status', d.metadata->'task'->>'priority',
         nullif(d.metadata->'task'->>'due_date', '')::date,
         pa.full_name, pb.full_name, pd.full_name, d.created_at
  from (select distinct on (a.target_id) a.* from audit_log a
         where a.action_type = 'task_deleted' and a.metadata ? 'task'
           and a.created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)))
         order by a.target_id, a.created_at desc) d
  left join profiles pa on pa.id = nullif(d.metadata->'task'->>'assigned_to', '')::uuid
  left join profiles pb on pb.id = nullif(d.metadata->'task'->>'assigned_by', '')::uuid
  left join profiles pd on pd.id = d.action_by
  where not exists (select 1 from tasks t where t.id = (d.metadata->'task'->>'id')::uuid)
  order by d.created_at desc;
end;$$;

create or replace function restore_deleted_task(p_audit_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare a audit_log; j jsonb; r tasks; tid uuid;
begin
  if not is_admin() then raise exception 'Only the CEO can restore a deleted task.'; end if;
  select * into a from audit_log where id = p_audit_id and action_type = 'task_deleted';
  if not found or not (a.metadata ? 'task') then raise exception 'That deleted task was not found.'; end if;
  j := a.metadata->'task';
  tid := (j->>'id')::uuid;
  if exists (select 1 from tasks where id = tid) then raise exception 'This task is already back.'; end if;

  -- People or a project removed since then are left empty rather than blocking the restore
  if nullif(j->>'assigned_to', '') is not null and not exists (select 1 from profiles where id = (j->>'assigned_to')::uuid) then
    j := j || '{"assigned_to": null}'; end if;
  if nullif(j->>'assigned_by', '') is not null and not exists (select 1 from profiles where id = (j->>'assigned_by')::uuid) then
    j := j || '{"assigned_by": null}'; end if;
  if nullif(j->>'project_id', '') is not null and not exists (select 1 from projects where id = (j->>'project_id')::uuid) then
    j := j || '{"project_id": null}'; end if;

  r := jsonb_populate_record(null::tasks, j);
  perform set_config('gss.task_restore', '1', true);
  insert into tasks select r.*;
  -- The insert checks stamp the CEO as the giver and reset the stage time; put the originals back
  update tasks set assigned_by = r.assigned_by, status_changed_at = r.status_changed_at,
                   started_at = r.started_at, completed_at = r.completed_at, updated_at = r.updated_at
   where id = tid;
  perform set_config('gss.task_restore', '', true);

  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
  values (auth.uid(), 'task_restored', 'tasks', tid::text,
          'Task "' || left(r.title, 120) || '" restored by ' || coalesce(my_name(), 'the CEO'),
          jsonb_build_object('from_audit', p_audit_id));
  if r.assigned_to is not null and r.assigned_to is distinct from auth.uid()
     and r.status not in ('completed', 'cancelled') then
    insert into notifications (user_id, type, title, message, link)
    values (r.assigned_to, 'task', 'A removed task is back',
            '"' || left(r.title, 120) || '" was restored by ' || coalesce(my_name(), 'the CEO') || '. Please carry on with it.', '/staff/tasks');
  end if;
  return tid;
end;$$;

revoke execute on function deleted_tasks(int) from public, anon;
revoke execute on function restore_deleted_task(uuid) from public, anon;
grant execute on function deleted_tasks(int) to authenticated;
grant execute on function restore_deleted_task(uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════
-- task_close_v1.sql — Finished tasks are confirmed and closed by the person who gave them (24 Dec 2026)
--
--  * The person doing the task marks it Done (completed) as before. It then shows "Waiting for confirmation"
--    and the person who gave it is told.
--  * The person who gave it (or the CEO / admin manager) either presses "Confirm & close" (confirmed_at,
--    confirmed_by) or "Send back" with a reason (back to Doing; returned_reason, and the doer is told).
--  * A closed task is locked for the person doing it. The giver or a manager can still reopen it: moving it
--    out of Done clears the confirmation.
--  * Closes on its own, with no wait, when the person marking it Done is the one who gave it, or nobody gave it.
--  * Tasks already Done before this update count as closed.
-- Needs kanban_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table tasks add column if not exists confirmed_at    timestamptz;
alter table tasks add column if not exists confirmed_by    uuid references profiles(id);
alter table tasks add column if not exists returned_reason text;
alter table tasks add column if not exists returned_at     timestamptz;

-- Everything finished before today's rule counts as closed (once: only rows never confirmed)
update tasks set confirmed_at = coalesce(completed_at, updated_at, now()), confirmed_by = assigned_by
 where status = 'completed' and confirmed_at is null
   and not exists (select 1 from business_settings where key = 'task_close_v1');
insert into business_settings (key, data) values ('task_close_v1', jsonb_build_object('run_at', now()))
on conflict (key) do nothing;

create index if not exists tasks_to_confirm on tasks (assigned_by) where status = 'completed' and confirmed_at is null;

-- Runs after task_allocation_guard and task_kanban (before-triggers fire in name order)
create or replace function task_close()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
        confirmer boolean := uid is null or is_manager() or uid = coalesce(old.assigned_by, new.assigned_by);
begin
  if tg_op = 'UPDATE' and old.confirmed_at is not null and not confirmer
     and (to_jsonb(new) - 'updated_at') is distinct from (to_jsonb(old) - 'updated_at') then
    raise exception 'This task is closed. Ask the person who gave it to reopen it.';
  end if;

  if new.status is distinct from 'completed' then
    new.confirmed_at := null; new.confirmed_by := null;
    -- Sent back: the giver moved a finished task back to Doing / To do with a reason
    -- (the screen sends returned_at with the reason; the person doing the task cannot set it)
    if tg_op = 'UPDATE' and old.status = 'completed' and new.returned_at is distinct from old.returned_at then
      if not confirmer then raise exception 'Only the person who gave the task, or a manager, can send it back.'; end if;
      new.returned_reason := nullif(btrim(left(new.returned_reason, 300)), '');
      if new.returned_reason is null or length(new.returned_reason) < 3 then raise exception 'Say what still needs to be done.'; end if;
      new.returned_at := now();
    elsif tg_op = 'UPDATE' then
      new.returned_reason := old.returned_reason; new.returned_at := old.returned_at;
    end if;
    return new;
  end if;

  -- Done. Closed straight away when the giver marks it Done, or when nobody (else) gave it.
  if tg_op = 'INSERT' or old.status is distinct from 'completed' then
    if new.assigned_by is null or new.assigned_by = new.assigned_to or (uid is not null and uid = new.assigned_by) then
      new.confirmed_at := now(); new.confirmed_by := coalesce(uid, new.assigned_by);
    else
      new.confirmed_at := null; new.confirmed_by := null;
    end if;
    return new;
  end if;

  -- Confirm & close, or take the confirmation back (giver / manager only)
  if new.confirmed_at is distinct from old.confirmed_at then
    if not confirmer then raise exception 'Only the person who gave the task, or a manager, can confirm and close it.'; end if;
    if new.confirmed_at is not null then new.confirmed_at := now(); new.confirmed_by := uid; else new.confirmed_by := null; end if;
  else
    new.confirmed_by := old.confirmed_by;
  end if;
  return new;
end;$$;
drop trigger if exists trg_task_zz_close on tasks;
create trigger trg_task_zz_close before insert or update on tasks
  for each row execute function task_close();

-- The giver is told when a task is waiting for them; the doer when it is closed or sent back
create or replace function task_close_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare me text := (select full_name from profiles where id = auth.uid());
begin
  if new.status = 'completed' and old.status is distinct from 'completed' and new.confirmed_at is null and new.assigned_by is not null then
    insert into notifications (user_id, type, title, message, link)
      values (new.assigned_by, 'task', 'Task done: please confirm', new.title || coalesce(' · ' || me, ''), '/staff/tasks?tab=to_confirm');
  end if;
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid() then
    if new.confirmed_at is not null and old.confirmed_at is null and old.status = 'completed' then
      insert into notifications (user_id, type, title, message, link)
        values (new.assigned_to, 'task', 'Task confirmed and closed', new.title || coalesce(' · ' || me, ''), '/staff/tasks');
    end if;
    if new.returned_at is distinct from old.returned_at and new.returned_at is not null then
      insert into notifications (user_id, type, title, message, link)
        values (new.assigned_to, 'task', 'Task sent back', new.title || ': ' || new.returned_reason || coalesce(' · ' || me, ''), '/staff/tasks');
    end if;
  end if;
  return new;
end;$$;
drop trigger if exists trg_task_close_notify on tasks;
create trigger trg_task_close_notify after update on tasks
  for each row execute function task_close_notify();

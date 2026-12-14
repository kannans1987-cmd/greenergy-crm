-- Task teams (14 Dec 2026)
-- When one task is given to several people (task_group_v1.sql), each worker sees only their own copy, so they
-- did not know who they were working with. Now:
--   · task_team(): for every task group the signed-in person is in (or gave, or can allocate), the people on it,
--     their designation, phone and progress. Staff see only teams they are part of.
--   · The "New task for you" alert names the day and the rest of the team.
-- Needs task_group_v1.sql and task_delete_v2.sql. Safe to run more than once.

create or replace function task_team()
returns table (group_id uuid, task_id uuid, title text, due_date date, assigned_to uuid,
               full_name text, designation text, phone text, status text, blocked boolean)
language sql stable security definer set search_path = public as $$
  select t.group_id, t.id, t.title, t.due_date, t.assigned_to,
         p.full_name, p.designation, p.phone, t.status, coalesce(t.blocked, false)
  from tasks t
  left join profiles p on p.id = t.assigned_to
  where t.group_id is not null and is_staff()
    and t.group_id in (select m.group_id from tasks m
                        where m.group_id is not null
                          and (m.assigned_to = auth.uid() or m.assigned_by = auth.uid() or can_allocate()))
  order by t.group_id, p.full_name;
$$;
revoke execute on function task_team() from public, anon;
grant execute on function task_team() to authenticated;

-- The alert names the day and the team. It runs after the whole insert, so every copy of the group is there.
create or replace function task_assign_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare team text;
begin
  if current_setting('gss.task_restore', true) = '1' then return new; end if;
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    if new.group_id is not null then
      select string_agg(p.full_name, ', ' order by p.full_name) into team
        from tasks t join profiles p on p.id = t.assigned_to
       where t.group_id = new.group_id and t.assigned_to is distinct from new.assigned_to;
    end if;
    insert into notifications (user_id, type, title, message, link)
      values (new.assigned_to, 'task', case when team is null then 'New task for you' else 'New team task for you' end,
              new.title || coalesce(' · on ' || to_char(new.due_date, 'DD Mon'), '')
                || coalesce(' · team: ' || team, '')
                || coalesce(' · from ' || (select full_name from profiles where id = auth.uid()), ''),
              '/staff/tasks');
  end if;
  return new;
end;$$;

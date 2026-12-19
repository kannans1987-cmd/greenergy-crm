-- Task times and sites for field work (19 Dec 2026)
-- Nobody could tell which team was at which site, or when, on a given day. Now:
--   · tasks.start_time / tasks.end_time: the working window that day; tasks.site: where, when it is not a project.
--   · Field staff (is_field_crew(designation): technician, helper, electrician, installer, site engineer …) must be
--     given the day, the start and end time, and the project or site. Checked on new tasks, and when any of those
--     fields or the person changes, so updating progress on an old task is never blocked.
--   · End time must be after start time, for everyone.
--   · The "New task" alert names the time and the site.
-- Needs task_team_v1.sql and pm_team_v1.sql (is_field_crew). Safe to run more than once.

alter table tasks add column if not exists start_time time;
alter table tasks add column if not exists end_time   time;
alter table tasks add column if not exists site       text;
create index if not exists tasks_day on tasks (due_date) where due_date is not null;

create or replace function task_schedule_check()
returns trigger language plpgsql security definer set search_path = public as $$
declare d text; nm text;
begin
  new.site := nullif(btrim(left(coalesce(new.site, ''), 160)), '');
  if new.start_time is not null and new.end_time is not null and new.end_time <= new.start_time then
    raise exception 'The end time must be after the start time.';
  end if;
  -- A restored task comes back exactly as it was (task_delete_v2.sql)
  if new.status = 'cancelled' or new.assigned_to is null or current_setting('gss.task_restore', true) = '1' then return new; end if;
  if tg_op = 'UPDATE'
     and new.assigned_to is not distinct from old.assigned_to and new.due_date   is not distinct from old.due_date
     and new.start_time  is not distinct from old.start_time  and new.end_time   is not distinct from old.end_time
     and new.project_id  is not distinct from old.project_id  and new.site       is not distinct from old.site then
    return new;
  end if;
  select designation, full_name into d, nm from profiles where id = new.assigned_to;
  if is_field_crew(d) then
    if new.due_date is null or new.start_time is null or new.end_time is null then
      raise exception '% is field staff: choose the day, the start time and the end time.', coalesce(nm, 'This person');
    end if;
    if new.project_id is null and new.site is null then
      raise exception '% is field staff: choose the project or type the site / location.', coalesce(nm, 'This person');
    end if;
  end if;
  return new;
end;$$;

drop trigger if exists task_schedule_check on tasks;
create trigger task_schedule_check before insert or update on tasks
  for each row execute function task_schedule_check();

-- The alert names the day, the time, the site and the team
create or replace function task_assign_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare team text; place text;
begin
  if current_setting('gss.task_restore', true) = '1' then return new; end if;
  if new.assigned_to is not null and new.assigned_to is distinct from auth.uid()
     and (tg_op = 'INSERT' or new.assigned_to is distinct from old.assigned_to) then
    if new.group_id is not null then
      select string_agg(p.full_name, ', ' order by p.full_name) into team
        from tasks t join profiles p on p.id = t.assigned_to
       where t.group_id = new.group_id and t.assigned_to is distinct from new.assigned_to;
    end if;
    select coalesce(pr.job_number || ' ', '') || coalesce(pr.customer_name, pr.name) into place
      from projects pr where pr.id = new.project_id;
    place := coalesce(place, new.site);
    insert into notifications (user_id, type, title, message, link)
      values (new.assigned_to, 'task', case when team is null then 'New task for you' else 'New team task for you' end,
              new.title || coalesce(' · on ' || to_char(new.due_date, 'DD Mon'), '')
                || coalesce(' · ' || ltrim(to_char(new.start_time, 'HH12:MI AM'), '0')
                            || coalesce(' to ' || ltrim(to_char(new.end_time, 'HH12:MI AM'), '0'), ''), '')
                || coalesce(' · at ' || place, '')
                || coalesce(' · team: ' || team, '')
                || coalesce(' · from ' || (select full_name from profiles where id = auth.uid()), ''),
              '/staff/tasks');
  end if;
  return new;
end;$$;

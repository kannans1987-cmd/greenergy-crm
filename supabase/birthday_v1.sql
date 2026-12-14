-- Staff birthdays: each person's date of birth, birthday alerts for everyone on the day,
-- and an advance alert for the CEO.
-- The year of birth stays private: only the person and the CEO see it; co-workers see the day and month.

create table if not exists staff_birthdays (
  employee_id   uuid primary key references profiles(id) on delete cascade,
  date_of_birth date not null check (date_of_birth >= '1930-01-01'),
  updated_by    uuid references profiles(id) on delete set null,
  updated_at    timestamptz default now()
);
alter table staff_birthdays enable row level security;

drop policy if exists "Own birthday or CEO" on staff_birthdays;
create policy "Own birthday or CEO" on staff_birthdays for select to authenticated
  using (employee_id = auth.uid() or is_admin());
-- Changes go through set_birthday() only
revoke insert, update, delete on staff_birthdays from anon, authenticated;

-- This year's birthday for a date of birth (29 Feb is kept on 28 Feb in other years)
create or replace function birthday_in_year(p_dob date, p_year int)
returns date language sql immutable as $$
  select make_date(p_year, extract(month from p_dob)::int,
    least(extract(day from p_dob)::int,
          extract(day from (make_date(p_year, extract(month from p_dob)::int, 1) + interval '1 month - 1 day'))::int));
$$;

-- The next birthday on or after a day
create or replace function next_birthday(p_dob date, p_from date)
returns date language sql immutable as $$
  select case when birthday_in_year(p_dob, extract(year from p_from)::int) >= p_from
    then birthday_in_year(p_dob, extract(year from p_from)::int)
    else birthday_in_year(p_dob, extract(year from p_from)::int + 1) end;
$$;

create or replace function ist_today()
returns date language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date; $$;

-- Set (or clear, with null) a date of birth: your own, or anyone's for the CEO
create or replace function set_birthday(p_employee uuid, p_dob date)
returns void language plpgsql security definer set search_path = public as $$
declare v_name text;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in again'; end if;
  if p_employee is distinct from auth.uid() and not is_admin() then
    raise exception 'Only the CEO can set another person''s date of birth';
  end if;
  select full_name into v_name from profiles where id = p_employee;
  if v_name is null then raise exception 'Staff member not found'; end if;

  if p_dob is null then
    delete from staff_birthdays where employee_id = p_employee;
  else
    if p_dob < date '1930-01-01' or p_dob > ist_today() - interval '14 years' then
      raise exception 'Please check the date of birth';
    end if;
    insert into staff_birthdays (employee_id, date_of_birth, updated_by, updated_at)
    values (p_employee, p_dob, auth.uid(), now())
    on conflict (employee_id) do update
      set date_of_birth = excluded.date_of_birth, updated_by = excluded.updated_by, updated_at = now();
  end if;

  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'staff_birthday', 'profiles', p_employee::text,
          case when p_dob is null then 'Date of birth removed: ' else 'Date of birth saved: ' end || v_name);
end $$;

-- Birthdays in the next p_days days (0 = today only), for every staff member.
-- The age (turning) is shown only to the CEO and to the person themselves.
create or replace function upcoming_birthdays(p_days int default 30)
returns table (employee_id uuid, full_name text, designation text, avatar_url text,
               birthday date, days_away int, turning int)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, p.designation, p.avatar_url, n.d, (n.d - ist_today())::int,
         case when is_admin() or p.id = auth.uid()
              then (extract(year from n.d) - extract(year from b.date_of_birth))::int end
  from staff_birthdays b
  join profiles p on p.id = b.employee_id and p.status = 'active'
  cross join lateral (select next_birthday(b.date_of_birth, ist_today()) as d) n
  where is_staff() and n.d - ist_today() between 0 and least(greatest(coalesce(p_days, 30), 0), 366)
  order by n.d, p.full_name;
$$;

-- Bell alerts (each sent once; safe to call many times a day):
--   on the day: a wish to the birthday person, and a reminder to every other active staff member;
--   up to 3 days before: an advance alert to the CEO.
create or replace function birthday_alerts()
returns int language plpgsql security definer set search_path = public as $$
declare
  v_today date := ist_today();
  r record; v_key text; n int := 0; c int;
begin
  -- Staff call it on opening the dashboard; the daily background job calls it with no user
  if auth.uid() is not null and not is_staff() then return 0; end if;
  perform pg_advisory_xact_lock(hashtext('greenergy_birthday_alerts'));

  for r in
    select p.id, p.full_name, p.designation, next_birthday(b.date_of_birth, v_today) as d
    from staff_birthdays b join profiles p on p.id = b.employee_id and p.status = 'active'
    where next_birthday(b.date_of_birth, v_today) - v_today between 0 and 3
  loop
    if r.d = v_today then
      v_key := '/staff/dashboard#bday-' || r.id || '-' || r.d;
      insert into notifications (user_id, type, title, message, link)
      select r.id, 'birthday', 'Happy birthday, ' || split_part(r.full_name, ' ', 1) || '! 🎂',
             'Wishing you a wonderful year ahead, from all of us at Greenergy.', v_key
      where not exists (select 1 from notifications where user_id = r.id and link = v_key);
      get diagnostics c = row_count; n := n + c;

      insert into notifications (user_id, type, title, message, link)
      select s.id, 'birthday', '🎂 Birthday today: ' || r.full_name,
             'Wish ' || r.full_name || coalesce(' (' || nullif(r.designation, '') || ')', '') || ' a happy birthday today!', v_key
      from profiles s
      where s.status = 'active' and s.id <> r.id
        and not exists (select 1 from notifications x where x.user_id = s.id and x.link = v_key);
      get diagnostics c = row_count; n := n + c;
    else
      v_key := '/staff/dashboard#bday-' || r.id || '-' || r.d || '-soon';
      insert into notifications (user_id, type, title, message, link)
      select a.id, 'birthday',
             '🎂 ' || r.full_name || '''s birthday ' || case when r.d - v_today = 1 then 'tomorrow' else 'in ' || (r.d - v_today) || ' days' end,
             r.full_name || coalesce(' (' || nullif(r.designation, '') || ')', '') || ' · ' || to_char(r.d, 'Dy DD Mon') || '. Advance reminder for you.', v_key
      from profiles a
      where a.role = 'admin' and a.status = 'active' and a.id <> r.id
        and not exists (select 1 from notifications x where x.user_id = a.id and x.link = v_key);
      get diagnostics c = row_count; n := n + c;
    end if;
  end loop;
  return n;
end $$;

revoke execute on function set_birthday(uuid, date) from public, anon;
revoke execute on function upcoming_birthdays(int) from public, anon;
revoke execute on function birthday_alerts() from public, anon;
grant execute on function set_birthday(uuid, date) to authenticated;
grant execute on function upcoming_birthdays(int) to authenticated;
grant execute on function birthday_alerts() to authenticated;

-- Every morning at 6:00 IST in the background, if pg_cron is available.
-- Without it, the alerts go out when anyone opens the dashboard.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('greenergy-birthdays', '30 0 * * *', 'select public.birthday_alerts()');
  end if;
exception when others then
  raise notice 'Could not schedule the birthday job: %', sqlerrm;
end $$;

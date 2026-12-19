-- ═══════════════════════════════════════════════════════════════
-- attendance_welfare_v1.sql
-- Weekly / monthly attendance report, early clock-in and late clock-out flags, and the welfare
-- amount for those days, sanctioned by the CEO.
--   · Business rules setting 'welfare' (the CEO edits it in Attendance → Attendance report):
--       enabled, early_before "08:30", early_amount 50, late_after "19:30", late_amount 100, weekoff_amount 0
--     A day's first clock-in before early_before is an EARLY clock-in; its last clock-out after late_after
--     (India time, also past midnight) is a LATE clock-out. Working on the weekly off day
--     (Business rules → Leave policy) can earn weekoff_amount. Eligible = the sum for that day.
--   · attendance_days(from, to): one row per person per day (at most 62 days, not after today) with the first
--     clock-in, last clock-out, minutes worked, late mark, flags, leave, eligible amount and the CEO's decision.
--     Team viewers (managers, Sr / Jr Admin Managers) see everyone; other staff see only themselves.
--   · The CEO sanctions a day (any amount up to 5000, 0 = rejected with a reason), undoes it, or sanctions every
--     pending eligible day of a period at the eligible amount. The person is told; the audit log keeps it.
-- Needs attendance_view_v1.sql (can_view_team_attendance), growth_v1.sql (setting), leave_policy_v1.sql
-- (leave_week_off) and leave_short_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

insert into business_settings (key, data) values ('welfare', jsonb_build_object(
  'enabled', true, 'early_before', '08:30', 'early_amount', 50, 'late_after', '19:30', 'late_amount', 100, 'weekoff_amount', 0))
on conflict (key) do nothing;

create table if not exists welfare_sanctions (
  id          uuid primary key default gen_random_uuid(),
  employee_id uuid not null references profiles(id) on delete cascade,
  day         date not null,
  eligible    numeric not null default 0,
  amount      numeric not null check (amount >= 0 and amount <= 5000),
  status      text not null check (status in ('sanctioned', 'rejected')),
  note        text,
  decided_by  uuid references profiles(id) on delete set null,
  decided_at  timestamptz not null default now(),
  unique (employee_id, day)
);
alter table welfare_sanctions enable row level security;
drop policy if exists "welfare_read" on welfare_sanctions;
create policy "welfare_read" on welfare_sanctions for select using (employee_id = auth.uid() or can_view_team_attendance());
revoke insert, update, delete on welfare_sanctions from anon, authenticated;
grant select on welfare_sanctions to authenticated;

create or replace function welfare_time(p_key text, p_default text)
returns time language sql stable set search_path = public as $$
  select coalesce(nullif(setting('welfare')->>p_key, '')::time, p_default::time)
$$;
create or replace function welfare_amt(p_key text)
returns numeric language sql stable set search_path = public as $$
  select greatest(0, least(5000, coalesce(nullif(setting('welfare')->>p_key, '')::numeric, 0)))
$$;

drop function if exists attendance_days(date, date);   -- v2 widens what it returns
create function attendance_days(p_from date, p_to date)
returns table (employee_id uuid, full_name text, designation text, attendance_mode text, day date,
               first_in timestamptz, last_out timestamptz, open_session boolean, sessions int, worked_minutes int,
               late_minutes int, late_excused boolean, early_in boolean, late_out boolean, week_off boolean,
               leave_type text, leave_half boolean, eligible numeric,
               sanction_status text, sanction_amount numeric, sanction_note text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_team boolean := can_view_team_attendance();
  v_to date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_on boolean := coalesce((setting('welfare')->>'enabled')::boolean, true);
  v_early time := welfare_time('early_before', '08:30');
  v_late  time := welfare_time('late_after', '19:30');
  a_early numeric := welfare_amt('early_amount');
  a_late  numeric := welfare_amt('late_amount');
  a_off   numeric := welfare_amt('weekoff_amount');
  v_off int[] := leave_week_off();
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in.'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Choose a valid period.'; end if;
  if p_to - p_from > 62 then raise exception 'Choose at most two months at a time.'; end if;
  return query
  with ppl as (
    select pr.id, pr.full_name, pr.designation, coalesce(pr.attendance_mode, 'office') as mode
      from profiles pr
     where pr.status = 'active' and pr.role <> 'admin'
       and (v_team or pr.id = auth.uid())
  ), days as (
    select p.*, g::date as d from ppl p, generate_series(p_from, v_to, interval '1 day') g
  ), att as (
    select a.employee_id as eid, a.date as d, min(a.clock_in_time) as fin, max(a.clock_out_time) as lout,
           bool_or(a.clock_out_time is null) as open_s, count(*)::int as n,
           round(sum(coalesce(a.total_hours * 60, extract(epoch from (a.clock_out_time - a.clock_in_time)) / 60, 0)))::int as mins,
           (array_agg(a.late_minutes order by a.clock_in_time))[1] as late_m,
           (array_agg(a.late_excused order by a.clock_in_time))[1] as late_x
      from attendance a
     where a.date between p_from and v_to and a.clock_in_time is not null
       and a.employee_id in (select id from ppl)
     group by a.employee_id, a.date
  ), lv as (
    select distinct on (l.employee_id, g::date) l.employee_id as eid, g::date as d, l.type, coalesce(l.duration, 'full') = 'half' as half
      from leaves l, generate_series(greatest(l.from_date, p_from), least(coalesce(l.to_date, l.from_date), v_to), interval '1 day') g
     where l.status = 'approved' and l.type <> 'permission' and l.employee_id in (select id from ppl)
     order by l.employee_id, g::date, coalesce(l.duration, 'full') = 'half'
  ), base as (
    select x.id, x.full_name, x.designation, x.mode, x.d, t.fin, t.lout, coalesce(t.open_s, false) as open_s, coalesce(t.n, 0) as n,
           coalesce(t.mins, 0) as mins, coalesce(t.late_m, 0) as late_m, coalesce(t.late_x, false) as late_x,
           (t.fin is not null and (t.fin at time zone 'Asia/Kolkata')::time < v_early) as e_in,
           (t.lout is not null and (t.lout at time zone 'Asia/Kolkata') > (x.d + v_late)) as l_out,
           extract(dow from x.d)::int = any(v_off) as off,
           v.type as lt, coalesce(v.half, false) as lh
      from days x
      left join att t on t.eid = x.id and t.d = x.d
      left join lv v on v.eid = x.id and v.d = x.d
  )
  select b.id, b.full_name, b.designation, b.mode, b.d, b.fin, b.lout, b.open_s, b.n, b.mins, b.late_m, b.late_x,
         b.e_in, b.l_out, b.off, b.lt, b.lh,
         case when not v_on or b.fin is null then 0
              else (case when b.e_in then a_early else 0 end) + (case when b.l_out then a_late else 0 end)
                 + (case when b.off then a_off else 0 end) end,
         w.status, w.amount, w.note
    from base b
    left join welfare_sanctions w on w.employee_id = b.id and w.day = b.d
   order by b.full_name, b.d;
end $$;

-- CEO: sanction one day (amount 0 = rejected, needs a reason)
create or replace function sanction_welfare(p_employee uuid, p_day date, p_amount numeric, p_note text)
returns welfare_sanctions language plpgsql security definer set search_path = public as $$
declare r welfare_sanctions; v_el numeric; v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_name text;
begin
  if not is_admin() then raise exception 'Only the CEO can sanction welfare amounts.'; end if;
  if p_amount is null or p_amount < 0 or p_amount > 5000 then raise exception 'Enter an amount from 0 to 5000.'; end if;
  if p_amount = 0 and v_note is null then raise exception 'Give a reason for rejecting it.'; end if;
  if length(coalesce(v_note, '')) > 300 then raise exception 'Keep the note under 300 characters.'; end if;
  if not exists (select 1 from attendance where employee_id = p_employee and date = p_day and clock_in_time is not null) then
    raise exception 'There is no attendance for that person on that day.';
  end if;
  select d.eligible into v_el from attendance_days(p_day, p_day) d where d.employee_id = p_employee;
  insert into welfare_sanctions (employee_id, day, eligible, amount, status, note, decided_by)
  values (p_employee, p_day, coalesce(v_el, 0), round(p_amount, 2), case when p_amount > 0 then 'sanctioned' else 'rejected' end, v_note, auth.uid())
  on conflict (employee_id, day) do update set eligible = excluded.eligible, amount = excluded.amount, status = excluded.status,
     note = excluded.note, decided_by = excluded.decided_by, decided_at = now()
  returning * into r;
  select full_name into v_name from profiles where id = p_employee;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'welfare_sanction', 'welfare_sanctions', r.id,
          coalesce(v_name, 'Staff') || ' · ' || to_char(p_day, 'DD Mon YYYY') || ': welfare ' ||
          case when r.status = 'sanctioned' then '₹' || r.amount || ' sanctioned' else 'rejected' end || coalesce(' (' || v_note || ')', ''));
  insert into notifications (user_id, type, title, message, link)
  values (p_employee, 'welfare', case when r.status = 'sanctioned' then 'Welfare amount sanctioned' else 'Welfare amount not sanctioned' end,
          to_char(p_day, 'DD Mon') || ': ' || case when r.status = 'sanctioned' then '₹' || r.amount else 'not sanctioned' end || coalesce(' · ' || v_note, ''),
          '/staff/attendance');
  return r;
end $$;

-- CEO: undo a decision (the day goes back to pending)
create or replace function clear_welfare(p_employee uuid, p_day date)
returns void language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not is_admin() then raise exception 'Only the CEO can change welfare decisions.'; end if;
  delete from welfare_sanctions where employee_id = p_employee and day = p_day returning id into v_id;
  if v_id is not null then
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'welfare_undo', 'welfare_sanctions', v_id,
            (select full_name from profiles where id = p_employee) || ' · ' || to_char(p_day, 'DD Mon YYYY') || ': welfare decision undone');
  end if;
end $$;

-- CEO: sanction every pending eligible day in a period at the eligible amount; one alert per person
create or replace function sanction_welfare_all(p_from date, p_to date)
returns int language plpgsql security definer set search_path = public as $$
declare n int := 0;
begin
  if not is_admin() then raise exception 'Only the CEO can sanction welfare amounts.'; end if;
  with src as (
    select d.employee_id, d.day, least(d.eligible, 5000) as amt from attendance_days(p_from, p_to) d
     where d.eligible > 0 and d.sanction_status is null
  ), ins as (
    insert into welfare_sanctions (employee_id, day, eligible, amount, status, decided_by)
    select s.employee_id, s.day, s.amt, s.amt, 'sanctioned', auth.uid() from src s
    on conflict (employee_id, day) do nothing
    returning welfare_sanctions.employee_id, welfare_sanctions.amount
  ), note as (
    insert into notifications (user_id, type, title, message, link)
    select i.employee_id, 'welfare', 'Welfare amount sanctioned',
           count(*) || ' day' || case when count(*) > 1 then 's' else '' end || ' · ₹' || sum(i.amount) ||
           ' (' || to_char(p_from, 'DD Mon') || ' to ' || to_char(p_to, 'DD Mon') || ')', '/staff/attendance'
      from ins i group by i.employee_id
    returning 1
  )
  select (select count(*) from ins)::int into n;
  insert into audit_log (action_by, action_type, target_entity, description)
  values (auth.uid(), 'welfare_sanction_all', 'welfare_sanctions',
          'Welfare sanctioned for ' || n || ' day(s), ' || to_char(p_from, 'DD Mon') || ' to ' || to_char(p_to, 'DD Mon YYYY'));
  return n;
end $$;

revoke execute on function attendance_days(date, date), sanction_welfare(uuid, date, numeric, text), clear_welfare(uuid, date),
  sanction_welfare_all(date, date) from public, anon;
grant execute on function attendance_days(date, date), sanction_welfare(uuid, date, numeric, text), clear_welfare(uuid, date),
  sanction_welfare_all(date, date), welfare_time(text, text), welfare_amt(text) to authenticated;

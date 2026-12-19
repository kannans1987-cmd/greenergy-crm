-- ═══════════════════════════════════════════════════════════════
-- attendance_welfare_v2.sql
-- Meal-based welfare for field staff (replaces v1's single early / late amounts). Setting 'welfare':
--   field_only true              only field staff (field designation, or the "Site / O&M" attendance type)
--   breakfast_before "07:30"     clock-in before this → Breakfast ₹50 …
--   breakfast_amount 50
--   lunch_amount 100             … and, if they also stay till daily_out_from, Lunch ₹100 (a full field day)
--   daily_in_by "11:30"          otherwise: clock-in by this time and stay till daily_out_from → daily allowance ₹47
--   half_amount 23.5             clock-in AFTER daily_in_by and stay till daily_out_from → half allowance ₹23.50 …
--   half_dinner_amount 23.5      … and, leaving after dinner_after, ₹23.50 extra (instead of Dinner ₹50)
--   daily_out_from "18:00"
--   daily_amount 47
--   dinner_after "19:00"         clock-out after this → Dinner ₹50 (on top of the above)
--   dinner_amount 50
--   weekoff_amount 0             worked on the weekly off day
-- Examples with these values: 7:00 → 19:15 = 50 + 100 + 50 = ₹200 · 9:45 → 18:00 = ₹47 · 9:45 → 19:30 = 47 + 50 = ₹97
--   · 11:45 → 18:00 = ₹23.50 · 11:45 → 19:30 = 23.50 + 23.50 = ₹47.
-- attendance_days() also returns welfare_parts ("Breakfast ₹50 + Lunch ₹100 + Dinner ₹50").
-- The early-in flag is the breakfast time, the late-out flag the dinner time.
-- Needs attendance_welfare_v1.sql and pm_team_v1.sql (is_field_crew). Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

-- Move the v1 setting to the new rules (keeps on / off, the weekly-off amount and the chosen staff)
update business_settings set data =
  jsonb_build_object('enabled', coalesce((data->>'enabled')::boolean, true), 'field_only', true,
    'breakfast_before', '07:30', 'breakfast_amount', 50, 'lunch_amount', 100,
    'daily_in_by', '11:30', 'daily_out_from', '18:00', 'daily_amount', 47, 'half_amount', 23.5, 'half_dinner_amount', 23.5,
    'dinner_after', '19:00', 'dinner_amount', 50,
    'weekoff_amount', coalesce(nullif(data->>'weekoff_amount', '')::numeric, 0))
  || case when data ? 'staff' then jsonb_build_object('staff', data->'staff') else '{}'::jsonb end
 where key = 'welfare' and not (data ? 'daily_amount');
insert into business_settings (key, data) values ('welfare', jsonb_build_object('enabled', true, 'field_only', true,
  'breakfast_before', '07:30', 'breakfast_amount', 50, 'lunch_amount', 100,
  'daily_in_by', '11:30', 'daily_out_from', '18:00', 'daily_amount', 47, 'half_amount', 23.5, 'half_dinner_amount', 23.5,
  'dinner_after', '19:00', 'dinner_amount', 50, 'weekoff_amount', 0))
on conflict (key) do nothing;
-- Late comers (after 11:30 AM): half allowance ₹23.50, and ₹23.50 extra after 7 PM. Added once to a saved setting.
update business_settings set data = data || jsonb_build_object('daily_in_by', '11:30', 'half_amount', 23.5, 'half_dinner_amount', 23.5)
 where key = 'welfare' and not (data ? 'half_amount');

alter table attendance add column if not exists manual_entry boolean not null default false;   -- attendance_manual_v1.sql

drop function if exists attendance_days(date, date);
create function attendance_days(p_from date, p_to date)
returns table (employee_id uuid, full_name text, designation text, attendance_mode text, day date,
               first_in timestamptz, last_out timestamptz, open_session boolean, sessions int, worked_minutes int,
               late_minutes int, late_excused boolean, early_in boolean, late_out boolean, week_off boolean,
               leave_type text, leave_half boolean, eligible numeric, welfare_parts text, field_staff boolean,
               half_day boolean, manual boolean,
               sanction_status text, sanction_amount numeric, sanction_note text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  v_team boolean := can_view_team_attendance();
  v_to date := least(p_to, (now() at time zone 'Asia/Kolkata')::date);
  v_on boolean := coalesce((setting('welfare')->>'enabled')::boolean, true);
  v_field_only boolean := coalesce((setting('welfare')->>'field_only')::boolean, true);
  t_bf    time := welfare_time('breakfast_before', '07:30');
  t_in_by time := welfare_time('daily_in_by', '11:30');
  t_out   time := welfare_time('daily_out_from', '18:00');
  t_din   time := welfare_time('dinner_after', '19:00');
  a_bf    numeric := welfare_amt('breakfast_amount');
  a_lunch numeric := welfare_amt('lunch_amount');
  a_daily numeric := welfare_amt('daily_amount');
  a_din   numeric := welfare_amt('dinner_amount');
  a_off   numeric := welfare_amt('weekoff_amount');
  a_half  numeric := welfare_amt('half_amount');
  a_hdin  numeric := welfare_amt('half_dinner_amount');
  v_off int[] := leave_week_off();
begin
  if auth.uid() is null or not is_staff() then raise exception 'Please sign in.'; end if;
  if p_from is null or p_to is null or p_from > p_to then raise exception 'Choose a valid period.'; end if;
  if p_to - p_from > 62 then raise exception 'Choose at most two months at a time.'; end if;
  return query
  with ppl as (
    select pr.id, pr.full_name, pr.designation, coalesce(pr.attendance_mode, 'office') as mode,
           (coalesce(pr.attendance_mode, 'office') = 'field' or is_field_crew(pr.designation)) as fieldy
      from profiles pr
     where pr.status = 'active' and pr.role <> 'admin'
       and (v_team or pr.id = auth.uid())
  ), days as (
    select p.*, g::date as d from ppl p, generate_series(p_from, v_to, interval '1 day') g
  ), att as (
    select a.employee_id as eid, a.date as d, min(a.clock_in_time) as fin, max(a.clock_out_time) as lout,
           bool_or(a.clock_out_time is null) as open_s, count(*)::int as n,
           bool_or(a.attendance_status = 'half_day') as half_d, bool_or(a.manual_entry) as man,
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
    select x.id, x.full_name, x.designation, x.mode, x.fieldy, x.d, t.fin, t.lout, coalesce(t.open_s, false) as open_s, coalesce(t.n, 0) as n,
           coalesce(t.half_d, false) as half_d, coalesce(t.man, false) as man,
           coalesce(t.mins, 0) as mins, coalesce(t.late_m, 0) as late_m, coalesce(t.late_x, false) as late_x,
           (t.fin at time zone 'Asia/Kolkata')::time as in_t,
           (t.lout at time zone 'Asia/Kolkata') as out_ts,
           extract(dow from x.d)::int = any(v_off) as off,
           v.type as lt, coalesce(v.half, false) as lh
      from days x
      left join att t on t.eid = x.id and t.d = x.d
      left join lv v on v.eid = x.id and v.d = x.d
  ), calc as (
    select b.*,
           (b.in_t is not null and b.in_t < t_bf) as bf,
           (b.out_ts is not null and b.out_ts >= b.d + t_out) as full_day,
           (b.out_ts is not null and b.out_ts > b.d + t_din) as din,
           (v_on and b.fin is not null and (not v_field_only or b.fieldy)) as pays
      from base b
  ), amt as (
    select c.*,
           case when c.pays and c.bf then a_bf else 0 end as m_bf,
           case when c.pays and c.bf and c.full_day then a_lunch else 0 end as m_lunch,
           case when c.pays and not c.bf and c.in_t <= t_in_by and c.full_day then a_daily else 0 end as m_daily,
           case when c.pays and not c.bf and c.in_t > t_in_by and c.full_day then a_half else 0 end as m_half,
           case when c.pays and c.din then (case when not c.bf and c.in_t > t_in_by then a_hdin else a_din end) else 0 end as m_din,
           (not c.bf and c.in_t > t_in_by) as late_comer,
           case when c.pays and c.off then a_off else 0 end as m_off
      from calc c
  )
  select m.id, m.full_name, m.designation, m.mode, m.d, m.fin, m.lout, m.open_s, m.n, m.mins, m.late_m, m.late_x,
         m.bf, m.din, m.off, m.lt, m.lh,
         m.m_bf + m.m_lunch + m.m_daily + m.m_half + m.m_din + m.m_off,
         nullif(concat_ws(' + ',
           case when m.m_bf > 0 then 'Breakfast ₹' || m.m_bf end,
           case when m.m_lunch > 0 then 'Lunch ₹' || m.m_lunch end,
           case when m.m_daily > 0 then 'Daily ₹' || m.m_daily end,
           case when m.m_half > 0 then 'Half day ₹' || trim_scale(m.m_half) end,
           case when m.m_din > 0 then (case when m.late_comer then 'Evening extra ₹' else 'Dinner ₹' end) || trim_scale(m.m_din) end,
           case when m.m_off > 0 then 'Weekly off ₹' || m.m_off end), ''),
         m.fieldy, m.half_d, m.man,
         w.status, w.amount, w.note
    from amt m
    left join welfare_sanctions w on w.employee_id = m.id and w.day = m.d
   order by m.full_name, m.d;
end $$;

revoke execute on function attendance_days(date, date) from public, anon;
grant execute on function attendance_days(date, date) to authenticated;

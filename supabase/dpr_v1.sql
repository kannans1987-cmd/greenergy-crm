-- ═══════════════════════════════════════════════════════════════
-- dpr_v1.sql — Daily progress report (DPR) for office and management staff
--
-- Who writes one (dpr_needed): admin managers (role task_manager), Sr / Jr Admin Managers and Project Managers, and staff whose
-- designation is an office assistant / office admin / project manager / Sr or Jr manager. The CEO can switch it
-- on or off for anyone in User Management (profiles.dpr_required: null = automatic). Field crew are not included:
-- their day is planned in tasks with times and sites (task_schedule_v1.sql).
--
-- One report per person per day: work done, calls and follow-ups, problems, tomorrow's plan, help needed.
--   * Written for today or yesterday only. After 8:00 PM IST on the day it is marked late.
--   * A reviewer reviews it (never their own): "OK" locks it,
--     "Send back" lets the writer correct it and send it again. The writer gets an alert.
--   * dpr_day(date) and dpr_month(month) give reviewers submitted / late / missing / on leave.
--     Days before this update, Sundays and approved full-day leave are never counted as missing.
-- Reviewers: the CEO always; others as the CEO ticks them (profiles.dpr_reviews), else automatic:
--   admin managers and Sr Admin Managers.
-- Writes go only through the functions below; staff read their own reports, reviewers read all.
-- ═══════════════════════════════════════════════════════════════

alter table profiles add column if not exists dpr_required boolean;   -- null = automatic (dpr_auto)
alter table profiles add column if not exists dpr_reviews  boolean;   -- null = automatic (admin manager, Sr Admin Manager)

create or replace function dpr_auto(p_role text, p_level text, p_designation text)
returns boolean language sql immutable as $$
  select coalesce(p_role, '') = 'task_manager' or coalesce(p_role, '') = 'employee' and (
    coalesce(p_level, '') in ('senior', 'junior', 'project')
    or coalesce(p_designation, '') ~* '(office\s*(assistant|admin|executive)|project\s*manager|(^|[^a-z])(sr|senior|jr|junior)\.?\s*(admin\s*)?manager)')
$$;

create or replace function dpr_needed(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(pr.dpr_required, dpr_auto(pr.role, pr.allocation_level, pr.designation))
                     from profiles pr where pr.id = p_user and pr.status = 'active'), false)
$$;

-- Reviews everyone's reports: the CEO (and Super Admin) always; anyone else as the CEO chose, else
-- automatic: admin manager (task_manager) or Sr Admin Manager
create or replace function dpr_reviewer()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and status = 'active'
                   and (role = 'admin' or coalesce(dpr_reviews, role = 'task_manager' or (role = 'employee' and allocation_level = 'senior'))))
$$;

create or replace function ist_today()
returns date language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date $$;

grant execute on function dpr_auto(text, text, text), dpr_needed(uuid), dpr_reviewer(), ist_today() to authenticated;

-- First day reports are expected (the day this update runs); earlier days never count as missing
insert into business_settings (key, data) values ('dpr', jsonb_build_object('start_date', ist_today()))
on conflict (key) do nothing;

create table if not exists daily_reports (
  id            uuid primary key default gen_random_uuid(),
  employee_id   uuid not null references profiles(id) on delete cascade,
  report_date   date not null,
  work_done     text not null,
  followups     text,
  issues        text,
  plan_tomorrow text not null,
  help_needed   text,
  submitted_at  timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  late          boolean not null default false,
  review_status text check (review_status in ('ok', 'redo')),
  review_note   text,
  reviewed_by   uuid references profiles(id) on delete set null,
  reviewed_at   timestamptz,
  unique (employee_id, report_date)
);
create index if not exists daily_reports_day on daily_reports (report_date);

alter table daily_reports enable row level security;
drop policy if exists "dpr_read" on daily_reports;
create policy "dpr_read" on daily_reports for select using (employee_id = auth.uid() or dpr_reviewer());
revoke insert, update, delete on daily_reports from anon, authenticated;
grant select on daily_reports to authenticated;

-- Write or correct my report for today or yesterday
create or replace function submit_daily_report(p_date date, p_work text, p_followups text, p_issues text, p_plan text, p_help text)
returns daily_reports language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  r daily_reports;
  v_late boolean;
  clip text[] := array[nullif(btrim(p_followups), ''), nullif(btrim(p_issues), ''), nullif(btrim(p_help), '')];
begin
  if me is null or not is_staff() then raise exception 'Please sign in.'; end if;
  if not dpr_needed(me) then raise exception 'Daily reports are not switched on for you. Ask the CEO.'; end if;
  if p_date is null or p_date > ist_today() then raise exception 'You can write a report only for today or yesterday.'; end if;
  if p_date < ist_today() - 1 then raise exception 'That day is closed. Reports can be written only for today or yesterday.'; end if;
  if length(btrim(coalesce(p_work, ''))) < 15 then raise exception 'Write what you did today (at least a line).'; end if;
  if length(btrim(coalesce(p_plan, ''))) < 5 then raise exception 'Write your plan for tomorrow.'; end if;
  if length(p_work) > 4000 or length(p_plan) > 2000 or length(coalesce(p_followups, '')) > 3000
     or length(coalesce(p_issues, '')) > 2000 or length(coalesce(p_help, '')) > 1000 then
    raise exception 'The report is too long. Keep each box short.';
  end if;

  select * into r from daily_reports where employee_id = me and report_date = p_date for update;
  if found and r.review_status = 'ok' then raise exception 'This report has been reviewed and can no longer be changed.'; end if;

  v_late := now() > ((p_date + time '20:00') at time zone 'Asia/Kolkata');
  if found then
    update daily_reports set work_done = btrim(p_work), followups = clip[1], issues = clip[2], plan_tomorrow = btrim(p_plan),
           help_needed = clip[3], updated_at = now(),
           -- a corrected (sent back) report counts as sent again
           review_status = null, review_note = case when r.review_status = 'redo' then null else review_note end,
           reviewed_by = case when r.review_status = 'redo' then null else reviewed_by end,
           reviewed_at = case when r.review_status = 'redo' then null else reviewed_at end
     where id = r.id returning * into r;
  else
    insert into daily_reports (employee_id, report_date, work_done, followups, issues, plan_tomorrow, help_needed, late)
    values (me, p_date, btrim(p_work), clip[1], clip[2], btrim(p_plan), clip[3], v_late)
    returning * into r;
  end if;
  return r;
end $$;

-- Reviewer: 'ok' (locks it) or 'redo' (send back with a note)
create or replace function review_daily_report(p_report uuid, p_status text, p_note text)
returns daily_reports language plpgsql security definer set search_path = public as $$
declare r daily_reports; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not dpr_reviewer() then raise exception 'Only the reviewers the CEO has chosen can review daily reports.'; end if;
  if p_status not in ('ok', 'redo') then raise exception 'Choose OK or Send back.'; end if;
  if p_status = 'redo' and v_note is null then raise exception 'Say what needs correcting.'; end if;
  if length(coalesce(v_note, '')) > 1000 then raise exception 'Keep the comment under 1000 characters.'; end if;
  select * into r from daily_reports where id = p_report for update;
  if not found then raise exception 'Report not found.'; end if;
  if r.employee_id = auth.uid() then raise exception 'You cannot review your own report.'; end if;
  update daily_reports set review_status = p_status, review_note = v_note, reviewed_by = auth.uid(), reviewed_at = now()
   where id = p_report returning * into r;
  insert into notifications (user_id, type, title, message, link)
  values (r.employee_id, 'daily_report',
          case when p_status = 'ok' then 'Daily report reviewed' else 'Daily report sent back: please correct' end,
          'Your report for ' || to_char(r.report_date, 'DD Mon') || coalesce(': ' || v_note, ' was marked OK.'),
          '/staff/daily-report?date=' || r.report_date);
  return r;
end $$;

-- Reviewer: everyone who owes a report, and where they stand on one day
create or replace function dpr_day(p_date date)
returns table (employee_id uuid, full_name text, designation text, allocation_level text, report_id uuid,
               submitted_at timestamptz, late boolean, review_status text, on_leave boolean, clocked_in boolean, before_start boolean)
language plpgsql stable security definer set search_path = public as $$
declare v_start date := coalesce((select (data->>'start_date')::date from business_settings where key = 'dpr'), ist_today());
begin
  if not dpr_reviewer() then raise exception 'Only the reviewers the CEO has chosen can see the team''s daily reports.'; end if;
  return query
  select pr.id, pr.full_name, pr.designation, pr.allocation_level, d.id, d.submitted_at, d.late, d.review_status,
         exists (select 1 from leaves l where l.employee_id = pr.id and l.status = 'approved' and l.type <> 'permission'
                   and coalesce(l.duration, 'full') <> 'half' and p_date between l.from_date and coalesce(l.to_date, l.from_date)),
         exists (select 1 from attendance a where a.employee_id = pr.id and a.date = p_date and a.clock_in_time is not null),
         p_date < v_start
    from profiles pr
    left join daily_reports d on d.employee_id = pr.id and d.report_date = p_date
   where pr.status = 'active' and (dpr_needed(pr.id) or d.id is not null)
   order by pr.full_name;
end $$;

-- Reviewer: a month's count per person. Due = working days (not Sunday, not on full-day leave) from the
-- start date / joining up to yesterday (today counts once it is past 8 PM or the report is in).
create or replace function dpr_month(p_month date)
returns table (employee_id uuid, full_name text, designation text, due int, on_time int, late int, missing int)
language plpgsql stable security definer set search_path = public as $$
declare
  v_start date := coalesce((select (data->>'start_date')::date from business_settings where key = 'dpr'), ist_today());
  m0 date := date_trunc('month', p_month)::date;
  m1 date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
  v_last date := case when now() > ((ist_today() + time '20:00') at time zone 'Asia/Kolkata') then ist_today() else ist_today() - 1 end;
begin
  if not dpr_reviewer() then raise exception 'Only the reviewers the CEO has chosen can see the team''s daily reports.'; end if;
  return query
  with ppl as (
    select pr.id, pr.full_name, pr.designation, greatest(m0, v_start, coalesce(pr.created_at::date, m0)) as d0
      from profiles pr where pr.status = 'active' and dpr_needed(pr.id)
  ), days as (
    select p.id, g::date as day
      from ppl p, generate_series(p.d0, least(m1, v_last), interval '1 day') g
     where extract(dow from g) <> 0
       and not exists (select 1 from leaves l where l.employee_id = p.id and l.status = 'approved' and l.type <> 'permission'
                         and coalesce(l.duration, 'full') <> 'half' and g::date between l.from_date and coalesce(l.to_date, l.from_date))
  )
  select p.id, p.full_name, p.designation,
         (select count(*) from days x where x.id = p.id)::int,
         (select count(*) from daily_reports d where d.employee_id = p.id and d.report_date between m0 and m1 and not d.late)::int,
         (select count(*) from daily_reports d where d.employee_id = p.id and d.report_date between m0 and m1 and d.late)::int,
         (select count(*) from days x where x.id = p.id
             and not exists (select 1 from daily_reports d where d.employee_id = p.id and d.report_date = x.day))::int
    from ppl p order by p.full_name;
end $$;

revoke execute on function submit_daily_report(date, text, text, text, text, text), review_daily_report(uuid, text, text),
  dpr_day(date), dpr_month(date) from public, anon;
grant execute on function submit_daily_report(date, text, text, text, text, text), review_daily_report(uuid, text, text),
  dpr_day(date), dpr_month(date) to authenticated;

-- Only the CEO switches daily reports on or off for a person (profile_guard from intern_v1.sql, plus dpr_required)
create or replace function profile_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() or current_setting('gss.intern_auto', true) = '1' then return new; end if;
  if new.role is distinct from old.role or new.status is distinct from old.status
     or new.price_access is distinct from old.price_access or new.email is distinct from old.email
     or new.approved_by is distinct from old.approved_by
     or new.quotation_access is distinct from old.quotation_access
     or new.quotation_view is distinct from old.quotation_view
     or new.allocation_level is distinct from old.allocation_level
     or new.bdm_team is distinct from old.bdm_team
     or new.invoice_access is distinct from old.invoice_access
     or new.pm_team is distinct from old.pm_team
     or new.intern is distinct from old.intern
     or new.dpr_required is distinct from old.dpr_required
     or new.dpr_reviews is distinct from old.dpr_reviews then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;

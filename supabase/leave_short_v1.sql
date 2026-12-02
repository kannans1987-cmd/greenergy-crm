-- ═══════════════════════════════════════════════════════════════
-- leave_short_v1.sql
-- Permission (up to 1 hour) and half-day leave, shown in Team attendance.
--   · Permission: one day, a from–to time inside office hours, at most 'permission_max_minutes'
--     (60 by default), at most 'permissions_per_month' a month (2 by default; 0 = no limit).
--     Applied for today or a later day. Not counted as leave or loss of pay.
--     ONE approval is final: the Sr Admin Manager (or admin manager) or the CEO.
--   · Half-day leave: casual or sick, one day, morning (first half) or afternoon (second half).
--     Counts as ½ day; the usual paid / loss-of-pay rules apply. Approval: Sr Admin Manager → CEO.
--   · The halves split at 'half_day_at' in Office hours (default: midway between start and close).
--   · Late marks: an approved morning half-day moves "on time until" to the split + grace; an approved
--     permission at the start of the day moves it to the end of the permission. Approving or withdrawing
--     later recalculates that day's late mark.
--   · team_leave_on() also returns the half / permission details (Team attendance for the CEO,
--     Super Admin, Sr / Jr Admin Manager and Project Manager).
-- Needs leave_policy_v1.sql, attendance_view_v1.sql and attendance_late_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

update business_settings set data = '{"permission_max_minutes": 60, "permissions_per_month": 2}'::jsonb || data where key = 'leave';

-- ═══ Table ═══
alter table leaves drop constraint if exists leaves_type_check;
alter table leaves add constraint leaves_type_check check (type in ('casual', 'sick', 'earned', 'absence', 'permission'));
alter table leaves add column if not exists duration     text not null default 'full';
alter table leaves add column if not exists half_session text;
alter table leaves add column if not exists perm_from    time;
alter table leaves add column if not exists perm_to      time;
alter table leaves drop constraint if exists leaves_duration_check;
alter table leaves add constraint leaves_duration_check check (
     (duration = 'full' and half_session is null and perm_from is null and type <> 'permission')
  or (duration = 'half' and half_session in ('first', 'second') and perm_from is null and type in ('casual', 'sick') and from_date = to_date)
  or (duration = 'permission' and type = 'permission' and half_session is null and perm_from is not null and perm_to > perm_from and from_date = to_date));
alter table leaves alter column days type numeric using days::numeric;

-- ═══ Office times ═══
create or replace function office_half_time()
returns time language plpgsql stable security definer set search_path = public as $$
declare s time := office_hours_time('start', '09:40'); e time := office_hours_time('end', '18:00');
begin
  return coalesce(nullif(setting('office_hours') ->> 'half_day_at', '')::time, s + (e - s) / 2);
exception when others then
  return s + (e - s) / 2;
end;$$;

create or replace function leave_label(l leaves)
returns text language sql stable set search_path = public as $$
  select case
    when l.type = 'permission' then 'Permission ' || to_char(l.from_date, 'DD Mon') || ', '
         || to_char(l.perm_from, 'HH12:MI') || '–' || to_char(l.perm_to, 'HH12:MI AM')
    when l.duration = 'half' then initcap(l.type) || ' leave, half day (' || case l.half_session when 'first' then 'morning' else 'afternoon' end
         || ') ' || to_char(l.from_date, 'DD Mon') || ' (' || l.paid_days || ' paid, ' || l.lop_days || ' LOP)'
    else initcap(l.type) || ' leave ' || to_char(l.from_date, 'DD Mon')
         || case when l.to_date <> l.from_date then ' – ' || to_char(l.to_date, 'DD Mon') else '' end
         || ' (' || l.days || ' day' || case when l.days = 1 then '' else 's' end || ': ' || l.paid_days || ' paid, ' || l.lop_days || ' LOP)'
  end;
$$;

-- ═══ The policy (half days count ½; permissions are neither leave nor loss of pay) ═══
create or replace function leave_apply_policy(l leaves)
returns leaves language plpgsql stable security definer set search_path = public as $$
declare s jsonb := setting('leave');
        applied date := coalesce((l.created_at at time zone 'Asia/Kolkata')::date, (now() at time zone 'Asia/Kolkata')::date);
        run numeric;
begin
  l.notice_days := l.from_date - applied;
  if l.type = 'permission' then
    l.days := 0; l.paid_days := 0; l.lop_days := 0; l.abrupt := false; l.termination_review := false;
    return l;
  end if;
  l.days := leave_working_days(l.from_date, l.to_date) * case when l.duration = 'half' then 0.5 else 1 end;
  l.abrupt := l.type in ('casual', 'earned') and l.notice_days < coalesce((s->>'notice_days')::int, 5);
  l.paid_days := case
    when l.type = 'absence' then 0
    when l.type = 'sick' then case when l.certificate_path is not null then l.days else 0 end
    when l.abrupt then 0
    else least(l.days, case when l.genuine then coalesce((s->>'casual_paid_days_genuine')::int, 2)
                            else coalesce((s->>'casual_paid_days')::int, 1) end)
  end;
  l.lop_days := greatest(0, l.days - l.paid_days);

  if l.type = 'absence' then
    select coalesce(sum(leave_working_days(a.from_date, a.to_date)), 0) into run from leaves a
     where a.employee_id = l.employee_id and a.type = 'absence' and a.id is distinct from l.id and a.status = 'approved'
       and a.from_date <= l.to_date + 7 and a.to_date >= l.from_date - 7;
    run := run + l.days;
  else
    run := l.days;
  end if;
  l.termination_review := l.type = 'absence' and l.status = 'approved'
    and run > coalesce((s->>'termination_days')::int, 10)
    and not l.explanation_accepted;
  return l;
end;$$;

-- Does a new leave clash with one already applied? Full days clash with everything; two half days only
-- when it is the same half; a permission with a half day only when it falls in that half; two permissions
-- when their times overlap.
create or replace function leave_clash(l leaves)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from leaves o
     where o.employee_id = l.employee_id and o.id is distinct from l.id and o.status not in ('rejected', 'cancelled')
       and o.from_date <= l.to_date and o.to_date >= l.from_date
       and case
         when o.duration = 'full' or l.duration = 'full' then true
         when o.duration = 'half' and l.duration = 'half' then o.half_session = l.half_session
         when o.duration = 'permission' and l.duration = 'permission' then o.perm_from < l.perm_to and l.perm_from < o.perm_to
         when o.duration = 'half' then case o.half_session when 'first' then l.perm_from < office_half_time() else l.perm_to > office_half_time() end
         else case l.half_session when 'first' then o.perm_from < office_half_time() else o.perm_to > office_half_time() end
       end);
$$;

create or replace function leave_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
        s jsonb := setting('leave');
        today date := (now() at time zone 'Asia/Kolkata')::date;
        ceo boolean := is_admin();
        first boolean := leave_first_reviewer();
        diff text[];
        p leaves;
        max_min int := greatest(15, least(240, coalesce((s->>'permission_max_minutes')::int, 60)));
        per_month int := greatest(0, coalesce((s->>'permissions_per_month')::int, 2));
        used int;
begin
  if tg_op = 'INSERT' then
    -- what kind of leave
    if new.type = 'permission' then
      new.duration := 'permission'; new.half_session := null;
    elsif coalesce(new.duration, 'full') = 'half' then
      new.duration := 'half'; new.perm_from := null; new.perm_to := null;
      new.to_date := new.from_date;
      if new.half_session not in ('first', 'second') or new.half_session is null then raise exception 'Choose the morning or the afternoon half.'; end if;
    else
      new.duration := 'full'; new.half_session := null; new.perm_from := null; new.perm_to := null;
    end if;

    if uid is not null then
      if new.type = 'absence' then
        if not (ceo or first) then raise exception 'Only the Sr Admin Manager or the CEO records an absence.'; end if;
        if new.employee_id = uid then raise exception 'You cannot record your own absence.'; end if;
        if new.to_date >= today then raise exception 'An absence is recorded after the day has passed.'; end if;
        new.status := 'approved'; new.approved_by := uid; new.approved_at := now(); new.recorded_by := uid;
      else
        new.employee_id := uid;
        new.status := 'pending'; new.approved_by := null; new.approved_at := null;
        if new.type not in ('casual', 'sick', 'permission') then raise exception 'Apply for casual leave, sick leave or a permission.'; end if;
        if new.type = 'casual' and new.from_date < today then
          raise exception 'Casual leave cannot start in the past. If you were away, tell the Sr Admin Manager (it is recorded as an absence).';
        end if;
        if new.type = 'sick' and new.from_date < today - coalesce((s->>'sick_backdate_days')::int, 7) then
          raise exception 'Sick leave can be applied up to % days after it started.', coalesce((s->>'sick_backdate_days')::int, 7);
        end if;
        if new.type = 'permission' then
          new.to_date := new.from_date;
          if new.from_date < today then raise exception 'A permission is applied for today or a later day.'; end if;
          if new.perm_from is null or new.perm_to is null or new.perm_to <= new.perm_from then raise exception 'Choose the time the permission starts and ends.'; end if;
          if extract(epoch from new.perm_to - new.perm_from) / 60 > max_min then
            raise exception 'A permission can be at most % minutes. For longer, apply for half-day leave.', max_min;
          end if;
          if new.perm_from < office_hours_time('start', '09:40') or new.perm_to > office_hours_time('end', '18:00') then
            raise exception 'A permission must be within office hours (% – %).',
              to_char(office_hours_time('start', '09:40'), 'HH12:MI AM'), to_char(office_hours_time('end', '18:00'), 'HH12:MI AM');
          end if;
          if extract(dow from new.from_date)::int = any (leave_week_off()) then raise exception 'That day is a weekly off.'; end if;
          if per_month > 0 then
            select count(*) into used from leaves
             where employee_id = new.employee_id and type = 'permission' and status not in ('rejected', 'cancelled')
               and date_trunc('month', from_date) = date_trunc('month', new.from_date);
            if used >= per_month then
              raise exception 'You have already used % permission(s) in %. The limit is % a month; apply for half-day leave instead.',
                used, to_char(new.from_date, 'FMMonth'), per_month;
            end if;
          end if;
        end if;
      end if;
      new.genuine := false; new.explanation_accepted := false; new.show_cause_at := null;
      new.sr_by := null; new.sr_at := null; new.sr_note := null; new.ceo_note := null;
    end if;
    new.created_at := coalesce(new.created_at, now());
    if new.from_date is null or new.to_date is null or new.to_date < new.from_date then raise exception 'Choose the first and last day of the leave.'; end if;
    if new.to_date > new.from_date + 90 then raise exception 'One application can cover at most 90 days.'; end if;
    if coalesce(length(btrim(new.reason)), 0) < 5 then raise exception 'Write the reason.'; end if;
    if leave_clash(new) then
      raise exception '%', case when new.duration = 'full' then 'There is already a leave or absence on these dates.'
                                 else 'There is already a leave, half day or permission at that time.' end;
    end if;
    p := leave_apply_policy(new);
    if p.days = 0 and p.type <> 'permission' then raise exception 'These dates are all weekly offs.'; end if;
    return p;
  end if;

  -- ── UPDATE ──
  if uid is null then return leave_apply_policy(new); end if;
  new.employee_id := old.employee_id; new.type := old.type; new.created_at := old.created_at; new.recorded_by := old.recorded_by;
  new.duration := old.duration; new.half_session := old.half_session; new.perm_from := old.perm_from; new.perm_to := old.perm_to;
  diff := array(select k from jsonb_object_keys(to_jsonb(new)) k where to_jsonb(new) -> k is distinct from to_jsonb(old) -> k);
  diff := array_remove(array_remove(diff, 'updated_at'), 'certificate_path');

  if old.employee_id = uid then
    if new.certificate_path is distinct from old.certificate_path then
      if old.type <> 'sick' then raise exception 'A certificate is only for sick leave.'; end if;
      if new.certificate_path is not null and split_part(new.certificate_path, '/', 1) <> uid::text then raise exception 'Upload the certificate from your own account.'; end if;
      if old.status in ('rejected', 'cancelled') then raise exception 'This leave is closed.'; end if;
      if old.status = 'approved' and old.approved_at < now() - interval '7 days' then raise exception 'Certificates are accepted up to 7 days after approval.'; end if;
    end if;
    if diff <> '{}' and not (diff <@ array['status'] and new.status = 'cancelled' and old.status in ('pending', 'sr_approved')) then
      raise exception 'You can attach a certificate or withdraw the leave. It is decided by the Sr Admin Manager and the CEO.';
    end if;
  elsif ceo then
    if new.status is distinct from old.status then
      if new.status = 'approved' and old.status = 'pending' and old.type <> 'permission' and not leave_goes_to_ceo(old.employee_id) then
        raise exception 'The Sr Admin Manager approves first; then it comes to you.';
      end if;
      if not ((old.status in ('pending', 'sr_approved') and new.status in ('approved', 'rejected'))
              or (old.status = 'approved' and new.status = 'cancelled')) then
        raise exception 'A leave cannot move from % to %.', old.status, new.status;
      end if;
      if new.status = 'rejected' and coalesce(length(btrim(new.ceo_note)), 0) < 3 then raise exception 'Say why the leave is rejected.'; end if;
      if new.status = 'approved' then
        if leave_working_days(new.from_date, new.to_date) > coalesce((s->>'termination_days')::int, 10)
           and not new.explanation_accepted and not (new.type = 'sick' and new.certificate_path is not null) then
          raise exception 'This leave is longer than % days. Accept the explanation (with a note) before approving, or reject it.', coalesce((s->>'termination_days')::int, 10);
        end if;
        new.approved_by := uid; new.approved_at := now();
      end if;
    end if;
    if new.explanation_accepted and not old.explanation_accepted and coalesce(length(btrim(new.ceo_note)), 0) < 3 then
      raise exception 'Note the explanation you accepted.';
    end if;
    if new.show_cause_at is distinct from old.show_cause_at and new.show_cause_at is not null then new.show_cause_at := now(); end if;
  elsif first then
    if not (diff <@ array['status', 'sr_note', 'genuine', 'sr_by', 'sr_at', 'approved_by', 'approved_at']) then
      raise exception 'You approve at the first level; the CEO gives the final approval.';
    end if;
    if old.status <> 'pending' then raise exception 'This leave is no longer waiting for the first-level approval.'; end if;
    if old.type = 'permission' then
      -- a permission needs one approval: yours is final
      if new.status not in ('approved', 'rejected') then raise exception 'Approve or reject the permission.'; end if;
      if new.status = 'approved' then new.approved_by := uid; new.approved_at := now(); end if;
    else
      if new.status not in ('sr_approved', 'rejected') then raise exception 'Approve it for the CEO, or reject it.'; end if;
      new.approved_by := old.approved_by; new.approved_at := old.approved_at;
    end if;
    if new.status = 'rejected' and coalesce(length(btrim(new.sr_note)), 0) < 3 then raise exception 'Say why it is rejected.'; end if;
    new.sr_by := uid; new.sr_at := now();
  else
    raise exception 'Leave is decided by the Sr Admin Manager and the CEO.';
  end if;
  new.updated_at := now();
  return leave_apply_policy(new);
end;$$;

-- ═══ Notifications ═══
create or replace function leave_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare who text := (select full_name from profiles where id = new.employee_id);
        what text := leave_label(new);
        perm boolean := new.type = 'permission';
begin
  if tg_op = 'INSERT' and new.type = 'absence' then
    insert into notifications (user_id, type, title, message, link)
      values (new.employee_id, 'leave', 'Recorded as absent without intimation',
              to_char(new.from_date, 'DD Mon') || case when new.to_date <> new.from_date then ' – ' || to_char(new.to_date, 'DD Mon') else '' end
                || ': ' || new.lop_days || ' day(s) loss of pay. Talk to the Sr Admin Manager if this is wrong.', '/staff/leave');
  elsif tg_op = 'INSERT' then
    insert into notifications (user_id, type, title, message, link)
      select p.id, 'leave',
             case when perm then 'Permission to approve' when leave_goes_to_ceo(new.employee_id) then 'Leave for your approval' else 'Leave to approve (1st level)' end,
             coalesce(who, 'Staff') || ': ' || what, '/staff/leave'
        from profiles p where p.status = 'active' and p.id <> new.employee_id
         and (case when leave_goes_to_ceo(new.employee_id) then p.role = 'admin'
                   else p.role = 'task_manager' or (p.role = 'employee' and p.allocation_level = 'senior') end);
  elsif new.status is distinct from old.status then
    if new.status = 'sr_approved' then
      insert into notifications (user_id, type, title, message, link)
        select id, 'leave', 'Leave for your final approval', coalesce(who, 'Staff') || ': ' || what ||
               coalesce(' · Sr Admin Manager: ' || new.sr_note, ''), '/staff/leave'
          from profiles where role = 'admin' and status = 'active';
    elsif new.status in ('approved', 'rejected') then
      insert into notifications (user_id, type, title, message, link)
        values (new.employee_id, 'leave', case when perm then 'Permission ' else 'Leave ' end || new.status,
                what || coalesce(' · ' || nullif(coalesce(new.ceo_note, new.sr_note), ''), ''), '/staff/leave');
      -- the CEO sees permissions the Sr Admin Manager approved
      if perm and new.status = 'approved' and not is_admin() then
        insert into notifications (user_id, type, title, message, link)
          select id, 'leave', 'Permission approved', coalesce(who, 'Staff') || ': ' || what || ' (approved by '
                 || coalesce((select full_name from profiles where id = auth.uid()), 'the Sr Admin Manager') || ')', '/staff/attendance'
            from profiles where role = 'admin' and status = 'active' and id <> new.employee_id;
      end if;
    end if;
  end if;
  if new.termination_review and (tg_op = 'INSERT' or not old.termination_review) then
    insert into notifications (user_id, type, title, message, link)
      select id, 'leave', 'Termination review: long leave without explanation',
             coalesce(who, 'Staff') || ': ' || what || '. Ask for a written explanation; if none is acceptable, issue a show-cause notice.', '/staff/leave'
        from profiles where status = 'active' and (role = 'admin' or (role = 'employee' and allocation_level = 'senior'));
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
      values (auth.uid(), 'leave_termination_review', 'leaves', new.id, coalesce(who, 'Staff') || ': ' || what);
  end if;
  return new;
end;$$;

-- ═══ Late marks that respect an approved permission / morning half-day ═══
-- Minutes late for a first clock-in (0 = on time)
create or replace function attendance_late_for(p_employee uuid, p_date date, p_in timestamptz)
returns int language plpgsql stable security definer set search_path = public as $$
declare base time := office_hours_time('start', '09:40');
        grace int := office_grace_minutes();
        upto time; pt time; mins int;
begin
  if p_in is null or p_date is null or extract(dow from p_date)::int = any (leave_week_off()) then return 0; end if;
  -- approved morning half-day: the day starts at the split
  if exists (select 1 from leaves where employee_id = p_employee and status = 'approved' and duration = 'half'
               and half_session = 'first' and p_date between from_date and to_date) then
    base := office_half_time();
  end if;
  upto := base + make_interval(mins => grace);
  -- approved permission that covers the start: on time until the permission ends
  select max(perm_to) into pt from leaves
   where employee_id = p_employee and status = 'approved' and duration = 'permission' and from_date = p_date
     and perm_from <= upto;
  if pt is not null and pt > upto then base := pt; upto := pt; end if;
  mins := floor(extract(epoch from (p_in at time zone 'Asia/Kolkata') - (p_date + base)) / 60)::int;
  -- whole minutes, as before: 10:20:59 is still on time when the grace ends at 10:20
  return case when mins > floor(extract(epoch from upto - base) / 60) then mins else 0 end;
end;$$;

create or replace function attendance_late()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.late_minutes := 0; new.late_excused := false; new.late_excuse_note := null; new.late_excused_by := null;
    if coalesce(new.session_no, 1) = 1 then
      new.late_minutes := attendance_late_for(new.employee_id, new.date, new.clock_in_time);
    end if;
    return new;
  end if;
  -- Only the CEO (excuse_late) or a recalculation after a leave decision changes late marks
  if not (auth.uid() is null or is_admin() or current_setting('gss.late_recalc', true) = '1') then
    new.late_minutes := old.late_minutes; new.late_excused := old.late_excused;
    new.late_excuse_note := old.late_excuse_note; new.late_excused_by := old.late_excused_by;
  end if;
  return new;
end;$$;

-- Recalculate a day's late mark (after a permission / half day is approved or withdrawn)
create or replace function attendance_recalc_late(p_employee uuid, p_date date)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform set_config('gss.late_recalc', '1', true);
  update attendance a set late_minutes = x.m,
         late_excused = case when x.m = 0 then false else a.late_excused end,
         late_excuse_note = case when x.m = 0 then null else a.late_excuse_note end,
         late_excused_by = case when x.m = 0 then null else a.late_excused_by end
    from (select id, attendance_late_for(employee_id, date, clock_in_time) as m from attendance
           where employee_id = p_employee and date = p_date and coalesce(session_no, 1) = 1) x
   where a.id = x.id and a.late_minutes is distinct from x.m;
  perform set_config('gss.late_recalc', '0', true);
end;$$;
revoke all on function attendance_recalc_late(uuid, date) from public, anon, authenticated;

create or replace function leave_late_recalc()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.duration in ('half', 'permission') and new.status is distinct from old.status
     and 'approved' in (new.status, old.status) then
    perform attendance_recalc_late(new.employee_id, new.from_date);
  end if;
  return null;
end;$$;
drop trigger if exists trg_leave_late_recalc on leaves;
create trigger trg_leave_late_recalc after update on leaves for each row execute function leave_late_recalc();

-- ═══ Team attendance: who is on leave / half day / permission that day ═══
drop function if exists team_leave_on(date);
create function team_leave_on(p_date date)
returns table (employee_id uuid, type text, status text, duration text, half_session text, perm_from time, perm_to time)
language sql stable security definer set search_path = public as $fn$
  select l.employee_id, l.type, l.status, l.duration, l.half_session, l.perm_from, l.perm_to
    from leaves l
   where can_view_team_attendance()
     and p_date between l.from_date and l.to_date
     and l.status in ('pending', 'sr_approved', 'approved')
   order by l.perm_from nulls first;
$fn$;
revoke all on function team_leave_on(date) from public, anon;
grant execute on function team_leave_on(date) to authenticated;

-- ═══ Month summary for payroll: half days count ½; permissions counted on their own ═══
drop function if exists leave_month_summary(date);
create function leave_month_summary(p_month date)
returns table (employee_id uuid, full_name text, casual_paid numeric, sick_paid numeric, lop numeric, absences numeric, pending int, permissions int)
language sql stable security definer set search_path = public as $$
  with d as (
    select l.id, l.employee_id, l.type, l.status, l.paid_days, g::date as day,
           case when l.duration = 'half' then 0.5 else 1 end as w,
           sum(case when l.duration = 'half' then 0.5 else 1 end) over (partition by l.id order by g) as cum
      from leaves l, generate_series(l.from_date, l.to_date, interval '1 day') g
     where l.status not in ('rejected', 'cancelled') and l.type <> 'permission'
       and extract(dow from g)::int <> all (leave_week_off())
  ), perm as (
    select employee_id, count(*)::int as n from leaves
     where type = 'permission' and status = 'approved' and date_trunc('month', from_date) = date_trunc('month', p_month)
     group by employee_id
  ), who as (
    select employee_id from d where date_trunc('month', d.day) = date_trunc('month', p_month)
    union select employee_id from perm
  )
  select p.id, p.full_name,
         coalesce(sum(d.w) filter (where d.status = 'approved' and d.type in ('casual', 'earned') and d.cum <= d.paid_days), 0),
         coalesce(sum(d.w) filter (where d.status = 'approved' and d.type = 'sick' and d.cum <= d.paid_days), 0),
         coalesce(sum(d.w) filter (where d.status = 'approved' and d.cum > d.paid_days), 0),
         coalesce(sum(d.w) filter (where d.type = 'absence'), 0),
         (count(distinct d.id) filter (where d.status in ('pending', 'sr_approved')))::int,
         coalesce(max(perm.n), 0)
    from who join profiles p on p.id = who.employee_id
    left join d on d.employee_id = p.id and date_trunc('month', d.day) = date_trunc('month', p_month)
    left join perm on perm.employee_id = p.id
   where leave_reviewer()
   group by p.id, p.full_name order by p.full_name;
$$;
revoke all on function leave_month_summary(date) from public, anon;
grant execute on function leave_month_summary(date) to authenticated;

-- A day with only a permission (no clock-in) is still a possible absence
create or replace function unexplained_absences(p_days int default 14)
returns table (employee_id uuid, full_name text, day date)
language sql stable security definer set search_path = public as $$
  select p.id, p.full_name, g::date
    from profiles p,
         generate_series((now() at time zone 'Asia/Kolkata')::date - least(greatest(p_days, 1), 60),
                         (now() at time zone 'Asia/Kolkata')::date - 1, interval '1 day') g
   where leave_reviewer()
     and p.status = 'active' and p.role <> 'admin'
     and g::date >= (p.created_at at time zone 'Asia/Kolkata')::date
     and extract(dow from g)::int <> all (leave_week_off())
     and not exists (select 1 from attendance a where a.employee_id = p.id and a.date = g::date)
     and not exists (select 1 from leaves l where l.employee_id = p.id and l.status not in ('rejected', 'cancelled')
                     and l.type <> 'permission' and g::date between l.from_date and l.to_date)
   order by p.full_name, g;
$$;
revoke all on function unexplained_absences(int) from public, anon;
grant execute on function unexplained_absences(int) to authenticated;

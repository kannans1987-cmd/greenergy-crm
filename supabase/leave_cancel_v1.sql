-- ═══════════════════════════════════════════════════════════════
-- leave_cancel_v1.sql
-- Staff cancel their own leave (3 Dec 2026), also after it is approved:
--   · Waiting (with the Sr Admin Manager or the CEO): withdraw it, as before.
--   · Approved leave, half day or permission: cancel it yourself until it starts (any day from today on;
--     a permission today only before its start time), with a reason. The CEO and the Sr Admin Manager are told.
--     Late marks for that day are recalculated, and a cancelled permission no longer counts in the monthly limit,
--     so the person can apply for another date.
--   · Already started, or a recorded absence: only the CEO can cancel it (as before).
--   · Who cancelled, when and why are kept on the leave (cancelled_by, cancelled_at, cancel_reason).
-- Needs leave_policy_v1.sql, leave_short_v1.sql and leave_forward_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table leaves add column if not exists cancelled_at  timestamptz;
alter table leaves add column if not exists cancelled_by  uuid references profiles(id) on delete set null;
alter table leaves add column if not exists cancel_reason text;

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
    new.cancelled_at := null; new.cancelled_by := null; new.cancel_reason := null;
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
    -- Cancel an approved leave / half day / permission yourself, before its day (leave_cancel_v1.sql)
    if new.status = 'cancelled' and old.status = 'approved' then
      if old.type = 'absence' then raise exception 'An absence is recorded by the Sr Admin Manager. Talk to them if it is wrong.'; end if;
      if old.from_date < today then raise exception 'This leave has already started, so it cannot be cancelled here. Ask the CEO.'; end if;
      if old.from_date = today and old.type = 'permission' and old.perm_from <= (now() at time zone 'Asia/Kolkata')::time then
        raise exception 'This permission has already started.';
      end if;
      if coalesce(length(btrim(new.cancel_reason)), 0) < 3 then raise exception 'Say why you are cancelling (e.g. going on another date).'; end if;
    end if;
    if diff <> '{}' and not (diff <@ array['status', 'cancel_reason'] and new.status = 'cancelled'
                             and old.status in ('pending', 'sr_approved', 'approved') and old.type <> 'absence') then
      raise exception 'You can attach a certificate, withdraw the leave, or cancel an approved leave before it starts. It is decided by the Sr Admin Manager and the CEO.';
    end if;
  elsif ceo then
    if new.status is distinct from old.status then
      if new.status = 'approved' and old.status = 'pending' and old.type <> 'permission' and not leave_goes_to_ceo(old.employee_id) then  -- the CEO may approve a permission straight away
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
      raise exception 'You forward it to the CEO (or reject it); the CEO gives the final approval.';
    end if;
    if old.status <> 'pending' then raise exception 'This request is no longer waiting for you (it is with the CEO or decided).'; end if;
    -- leave and permission alike: forward it to the CEO, or reject it
    if new.status not in ('sr_approved', 'rejected') then raise exception 'Forward it to the CEO for approval, or reject it.'; end if;
    new.approved_by := old.approved_by; new.approved_at := old.approved_at;
    if new.status = 'rejected' and coalesce(length(btrim(new.sr_note)), 0) < 3 then raise exception 'Say why it is rejected.'; end if;
    new.sr_by := uid; new.sr_at := now();
  else
    raise exception 'Leave is decided by the Sr Admin Manager and the CEO.';
  end if;
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    new.cancelled_at := now(); new.cancelled_by := uid;
    new.cancel_reason := nullif(btrim(left(coalesce(new.cancel_reason, ''), 300)), '');
  elsif new.cancel_reason is distinct from old.cancel_reason or new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'The cancellation details cannot be edited.';
  end if;
  new.updated_at := now();
  return leave_apply_policy(new);
end;$$;

create or replace function leave_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare who text := (select full_name from profiles where id = new.employee_id);
        actor text := (select full_name from profiles where id = auth.uid());
        what text := leave_label(new);
        perm boolean := new.type = 'permission';
        noun text := case when new.type = 'permission' then 'Permission' else 'Leave' end;
        to_ceo boolean := leave_goes_to_ceo(new.employee_id);
        by_ceo boolean := is_admin();
        note text;
begin
  if tg_op = 'INSERT' and new.type = 'absence' then
    insert into notifications (user_id, type, title, message, link)
      values (new.employee_id, 'leave', 'Recorded as absent without intimation',
              to_char(new.from_date, 'DD Mon') || case when new.to_date <> new.from_date then ' – ' || to_char(new.to_date, 'DD Mon') else '' end
                || ': ' || new.lop_days || ' day(s) loss of pay. Talk to the Sr Admin Manager if this is wrong.', '/staff/leave');
  elsif tg_op = 'INSERT' then
    -- straight to the CEO (the applicant is the Sr Admin Manager, or there is none); otherwise to the Sr Admin Manager
    insert into notifications (user_id, type, title, message, link)
      select p.id, 'leave',
             case when to_ceo then noun || ' for your approval' else noun || ' request: check and forward to the CEO' end,
             coalesce(who, 'Staff') || ': ' || what || ' · ' || left(new.reason, 120), '/staff/leave'
        from profiles p where p.status = 'active' and p.id <> new.employee_id
         and (case when to_ceo then p.role = 'admin' else p.id in (select leave_first_reviewer_ids()) end);
  elsif new.status is distinct from old.status then
    note := nullif(btrim(coalesce(new.ceo_note, '')), '');
    if new.status = 'sr_approved' then
      insert into notifications (user_id, type, title, message, link)
        select id, 'leave', noun || ' for your final approval',
               coalesce(who, 'Staff') || ': ' || what || ' · forwarded by ' || coalesce(actor, 'the Sr Admin Manager')
               || coalesce(' (' || nullif(btrim(new.sr_note), '') || ')', ''), '/staff/leave'
          from profiles where role = 'admin' and status = 'active' and id <> new.employee_id;
      insert into notifications (user_id, type, title, message, link)
        values (new.employee_id, 'leave', noun || ' forwarded to the CEO', what || ' · ' || coalesce(actor, 'The Sr Admin Manager')
                || ' approved it and sent it to the CEO for the final approval.', '/staff/leave');
    elsif new.status in ('approved', 'rejected') then
      insert into notifications (user_id, type, title, message, link)
        values (new.employee_id, 'leave', noun || ' ' || new.status || case when by_ceo then ' by the CEO' else '' end,
                what || coalesce(' · ' || coalesce(note, nullif(btrim(new.sr_note), '')), ''), '/staff/leave');
      -- the CEO's decision goes back to the Sr Admin Manager, who follows the request
      if by_ceo then
        insert into notifications (user_id, type, title, message, link)
          select r, 'leave', 'CEO ' || new.status || ': ' || coalesce(who, 'Staff') || '''s ' || lower(noun),
                 what || coalesce(' · CEO: ' || note, ''), '/staff/leave'
            from leave_first_reviewer_ids() r
           where r <> new.employee_id and r is distinct from auth.uid()
             and (new.sr_by = r or old.status = 'pending');
      end if;
    elsif new.status = 'cancelled' then
      if auth.uid() = new.employee_id and old.status = 'approved' then
        -- cancelled an approved leave: the CEO and the Sr Admin Manager are told (leave_cancel_v1.sql)
        insert into notifications (user_id, type, title, message, link)
          select p.id, 'leave', 'Approved ' || lower(noun) || ' cancelled by ' || coalesce(who, 'staff'),
                 what || coalesce(' · Reason: ' || new.cancel_reason, ''), '/staff/leave'
            from profiles p where p.status = 'active' and p.id <> new.employee_id
             and (p.role = 'admin' or p.id in (select leave_first_reviewer_ids()));
      elsif auth.uid() = new.employee_id then
        -- withdrawn: tell whoever had it waiting
        insert into notifications (user_id, type, title, message, link)
          select p.id, 'leave', noun || ' withdrawn', coalesce(who, 'Staff') || ' withdrew: ' || what, '/staff/leave'
            from profiles p where p.status = 'active' and p.id <> new.employee_id
             and (case when old.status = 'sr_approved' or to_ceo then p.role = 'admin' or p.id = old.sr_by
                       else p.id in (select leave_first_reviewer_ids()) end);
      else
        -- the CEO cancelled an approved leave
        insert into notifications (user_id, type, title, message, link)
          select x, 'leave', noun || ' cancelled by the CEO', coalesce(who, 'Staff') || ': ' || what || coalesce(' · ' || note, ''), '/staff/leave'
            from (select new.employee_id as x union select r from leave_first_reviewer_ids() r) t
           where x is distinct from auth.uid();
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

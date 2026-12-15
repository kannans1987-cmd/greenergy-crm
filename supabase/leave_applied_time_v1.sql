-- When was it applied? (15 Dec 2026)
-- A permission asked for shortly before it starts is easy to miss. The alert to the Sr Admin Manager / CEO
-- now says when it was applied, and a permission applied less than 2 hours before it starts (or after it
-- started) is marked "⚡ Short notice" in the alert title.
-- Patches leave_notify() in place (the request alert only); everything else in it is unchanged.
-- Needs leave_cancel_v1.sql (the current leave_notify). Safe to run more than once.

-- Minutes between applying and the start of a permission (negative = applied after it started); null for leave
create or replace function permission_notice_minutes(l leaves)
returns int language sql stable as $$
  select case when l.type = 'permission' and l.perm_from is not null then
    floor(extract(epoch from (((l.from_date + l.perm_from::time) at time zone 'Asia/Kolkata') - coalesce(l.created_at, now()))) / 60)::int end;
$$;

-- " · applied 15 Dec, 09:40 AM (20 min before it starts)"
create or replace function leave_applied_note(l leaves)
returns text language sql stable as $$
  select ' · applied ' || to_char(coalesce(l.created_at, now()) at time zone 'Asia/Kolkata', 'DD Mon, HH12:MI AM')
    || case
         when permission_notice_minutes(l) is null then ''
         when permission_notice_minutes(l) < 0 then ' (after it started)'
         when permission_notice_minutes(l) < 120 then ' (only ' || permission_notice_minutes(l) || ' min before it starts)'
         else '' end;
$$;

create or replace function leave_urgent_prefix(l leaves)
returns text language sql stable as $$
  select case when permission_notice_minutes(l) < 120 then '⚡ Short notice · ' else '' end;
$$;

do $$
declare
  def text := pg_get_functiondef('leave_notify()'::regprocedure);
  t_old text := $q$case when to_ceo then noun || ' for your approval' else noun || ' request: check and forward to the CEO' end,$q$;
  t_new text := $q$leave_urgent_prefix(new) || case when to_ceo then noun || ' for your approval' else noun || ' request: check and forward to the CEO' end,$q$;
  m_old text := $q$coalesce(who, 'Staff') || ': ' || what || ' · ' || left(new.reason, 120), '/staff/leave'$q$;
  m_new text := $q$coalesce(who, 'Staff') || ': ' || what || leave_applied_note(new) || ' · ' || left(new.reason, 120), '/staff/leave'$q$;
begin
  if position('leave_urgent_prefix' in def) > 0 then return; end if;   -- already patched
  if position(t_old in def) = 0 or position(m_old in def) = 0 then
    raise exception 'leave_notify() is not the expected version; run leave_cancel_v1.sql first';
  end if;
  execute replace(replace(def, t_old, t_new), m_old, m_new);
end $$;

-- Monthly business target banner (shown at the top of every staff page).
-- A project counts for the month its numbered job card (JC) was created from an accepted quotation.
-- Old running projects that were only given a JC number later (onboarded_at set) are not new business and
-- are left out. Every active staff member can read the progress; only the CEO (role admin) sets the targets.
-- Safe to run more than once.

insert into business_settings (key, data)
values ('business_target', '{"min": 30, "max": 50, "enabled": true, "message": ""}'::jsonb)
on conflict (key) do nothing;

-- When a project's job card was created (IST date), or null when it is not new business
create or replace function job_card_won_at(p projects) returns timestamptz
language sql stable security definer set search_path = public as $$
  select case when p.job_number is null or p.onboarded_at is not null then null
              else coalesce((select q.converted_at from quotation_requests q where q.id = p.quotation_id), p.created_at) end;
$$;
revoke all on function job_card_won_at(projects) from public, anon;
grant execute on function job_card_won_at(projects) to authenticated;

create or replace function business_target(p_month date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  today   date := (now() at time zone 'Asia/Kolkata')::date;
  m_start date := date_trunc('month', coalesce(p_month, today))::date;
  m_end   date := (date_trunc('month', coalesce(p_month, today)) + interval '1 month')::date;
  p_start date := (date_trunc('month', coalesce(p_month, today)) - interval '1 month')::date;
  cfg     jsonb;
  jobs    jsonb;
  n_now   int;
  n_prev  int;
  kw      numeric;
  best    int;
  leaders jsonb;
begin
  if not is_staff() then raise exception 'Staff only.'; end if;
  select data into cfg from business_settings where key = 'business_target';
  cfg := coalesce(cfg, '{}'::jsonb);

  with won as (
    select p.id, p.job_number, coalesce(p.customer_name, p.name) as customer, p.capacity_kwp, p.project_type,
           (job_card_won_at(p) at time zone 'Asia/Kolkata') as at_ist,
           -- who won it (order_credit_v1.sql); null until that update has run
           (select pr.full_name from order_credits oc join profiles pr on pr.id = oc.won_by where oc.quotation_id = p.quotation_id) as won_by
      from projects p
     where p.job_number is not null and p.onboarded_at is null
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'job_number', job_number, 'customer', customer, 'kw', capacity_kwp,
                                               'type', project_type, 'at', at_ist, 'won_by', won_by) order by at_ist desc)
                    filter (where at_ist >= m_start and at_ist < m_end), '[]'::jsonb),
         count(*) filter (where at_ist >= m_start and at_ist < m_end),
         count(*) filter (where at_ist >= p_start and at_ist < m_start),
         coalesce(sum(capacity_kwp) filter (where at_ist >= m_start and at_ist < m_end), 0)
    into jobs, n_now, n_prev, kw
    from won;

  -- top performers this month (orders won)
  select coalesce(jsonb_agg(jsonb_build_object('name', n, 'won', c) order by c desc, n), '[]'::jsonb) into leaders from (
    select pr.full_name n, count(*) c
      from projects p join order_credits oc on oc.quotation_id = p.quotation_id join profiles pr on pr.id = oc.won_by
     where p.job_number is not null and p.onboarded_at is null and job_card_won_at(p) is not null
       and (job_card_won_at(p) at time zone 'Asia/Kolkata') >= m_start and (job_card_won_at(p) at time zone 'Asia/Kolkata') < m_end
     group by pr.full_name order by count(*) desc, pr.full_name limit 5) t;

  -- best month so far (for "new record" messages)
  select coalesce(max(c), 0) into best from (
    select count(*) c from projects p
     where p.job_number is not null and p.onboarded_at is null and job_card_won_at(p) is not null
       and (job_card_won_at(p) at time zone 'Asia/Kolkata') < m_start
     group by date_trunc('month', job_card_won_at(p) at time zone 'Asia/Kolkata')) t;

  return jsonb_build_object(
    'month', m_start, 'today', today,
    'days_in_month', (m_end - m_start), 'day_of_month', least(greatest(today - m_start + 1, 0), m_end - m_start),
    'min', coalesce((cfg->>'min')::int, 30), 'max', coalesce((cfg->>'max')::int, 50),
    'enabled', coalesce((cfg->>'enabled')::boolean, true), 'message', coalesce(cfg->>'message', ''),
    'count', n_now, 'kw', kw, 'last_month', n_prev, 'best_month', best, 'jobs', jobs, 'leaders', leaders,
    -- pipeline: what can still become a job card this month
    'accepted', (select count(*) from quotation_requests where status in ('customer_accepted', 'advance_pending') and project_id is null),
    'hot',      (select count(*) from quotation_requests where lead_temperature = 'hot' and project_id is null
                    and status not in ('project_created', 'rejected', 'cancelled')),
    'sent',     (select count(*) from quotation_requests where status = 'sent_to_customer' and project_id is null)
  );
end;$$;
revoke all on function business_target(date) from public, anon;
grant execute on function business_target(date) to authenticated;

-- CEO sets the targets and an optional message of the month
create or replace function set_business_target(p_min int, p_max int, p_message text default '', p_enabled boolean default true)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Only the CEO can set the business target.'; end if;
  if p_min is null or p_min < 1 or p_min > 1000 then raise exception 'Minimum target must be between 1 and 1000.'; end if;
  if p_max is null or p_max < p_min or p_max > 1000 then raise exception 'Maximum target must be at least the minimum (and at most 1000).'; end if;
  if length(coalesce(p_message, '')) > 200 then raise exception 'Keep the message under 200 letters.'; end if;
  insert into business_settings (key, data, updated_by, updated_at)
  values ('business_target', jsonb_build_object('min', p_min, 'max', p_max, 'message', trim(coalesce(p_message, '')), 'enabled', coalesce(p_enabled, true)), auth.uid(), now())
  on conflict (key) do update set data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'business_target', 'business_settings', 'business_target',
          'Monthly target set: minimum ' || p_min || ', maximum ' || p_max || case when coalesce(p_enabled, true) then '' else ' (banner off)' end);
end;$$;
revoke all on function set_business_target(int, int, text, boolean) from public, anon;
grant execute on function set_business_target(int, int, text, boolean) to authenticated;

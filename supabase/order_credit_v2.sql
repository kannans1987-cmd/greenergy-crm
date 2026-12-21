-- ═══════════════════════════════════════════════════════════════
-- order_credit_v2.sql — Correct "who won" quickly, and choose the closer when the job card is made
--
--   * order_credit_reason(q, person): why the automatic credit went to that person
--       (follow-up person / most follow-ups / prepared the quotation / logged the enquiry).
--   * order_credit_suggest(q): the automatic choice for a quotation, with its reason (job card form).
--   * convert_quotation_with_credit(q, won_by): creates the job card exactly like
--       convert_quotation_to_project, but credits the person the CEO / admin manager chose.
--       Only that person is told "Order won". Empty won_by = the automatic rule, as before.
--   * order_credit_on_job_card (trigger): if a credit was already chosen, keep it and tell that person.
--   * set_order_credits_bulk(quotations[], won_by, reason): the CEO / admin manager re-credits many orders
--       at once (lead_by kept), each change in the audit log, one alert to the new person.
--   * order_wins: each order also carries won_by_id, why it was credited, and can_edit for managers.
-- Needs order_credit_v1.sql and workflow_v2.sql. Safe to run more than once. Deletes nothing.
-- ═══════════════════════════════════════════════════════════════

create or replace function order_credit_reason(p_quotation uuid, p_person uuid)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_person is null then null
    when exists (select 1 from quotation_requests q where q.id = p_quotation and q.follow_up_manager_id = p_person) then 'follow-up person on the quotation'
    when exists (select 1 from quotation_follow_ups f where f.quotation_id = p_quotation and f.created_by = p_person) then 'logged the most follow-ups'
    when exists (select 1 from quotation_requests q where q.id = p_quotation and q.assigned_sales_id = p_person) then 'prepared the quotation'
    when exists (select 1 from quotation_requests q where q.id = p_quotation and q.created_by = p_person) then 'logged the enquiry'
    else 'automatic' end
$$;

create or replace function order_credit_suggest(p_quotation uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare w uuid;
begin
  if not is_staff() then raise exception 'Staff only.'; end if;
  w := order_credit_default(p_quotation);
  return jsonb_build_object('won_by', w, 'name', (select full_name from profiles where id = w), 'reason', order_credit_reason(p_quotation, w));
end $$;

-- The job card trigger: keep a credit chosen beforehand, and tell the right person
create or replace function order_credit_on_job_card()
returns trigger language plpgsql security definer set search_path = public as $$
declare w uuid; l uuid; chosen uuid;
begin
  if new.project_id is not null and old.project_id is null then
    select won_by into chosen from order_credits where quotation_id = new.id;
    if found then
      w := chosen;
    else
      w := order_credit_default(new.id);
      l := case when exists (select 1 from profiles where id = new.created_by) then new.created_by end;
      insert into order_credits (quotation_id, won_by, lead_by, auto) values (new.id, w, l, true)
      on conflict (quotation_id) do nothing;
    end if;
    if w is not null then
      insert into notifications (user_id, type, title, message, link)
      values (w, 'order_won', '🏆 Order won: credited to you',
              coalesce(new.job_number, '') || ' · ' || coalesce(new.customer_name, '') || '. Great work!', '/staff/quotations/' || new.id);
    end if;
  end if;
  return new;
end $$;

-- Create the job card with the closer chosen by the CEO / admin manager
create or replace function convert_quotation_with_credit(p_quotation uuid, p_won_by uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare q quotation_requests%rowtype; res jsonb;
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager can create a job card.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  if p_won_by is not null then
    if not exists (select 1 from profiles where id = p_won_by) then raise exception 'Staff member not found.'; end if;
    if q.project_id is null then
      -- set before the job card exists; the trigger keeps it (all in one transaction: undone if the job card fails)
      insert into order_credits (quotation_id, won_by, lead_by, auto, note, set_by, set_at)
      values (p_quotation, p_won_by, case when exists (select 1 from profiles where id = q.created_by) then q.created_by end,
              p_won_by is not distinct from order_credit_default(p_quotation),
              case when p_won_by is distinct from order_credit_default(p_quotation) then 'Chosen when the job card was created' end,
              auth.uid(), now())
      on conflict (quotation_id) do update set won_by = excluded.won_by, auto = excluded.auto, note = excluded.note,
        set_by = excluded.set_by, set_at = excluded.set_at;
    end if;
  end if;
  res := convert_quotation_to_project(p_quotation);
  if p_won_by is not null and p_won_by is distinct from order_credit_default(p_quotation) then
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'order_credit', 'quotation_requests', p_quotation,
            coalesce((select job_number from quotation_requests where id = p_quotation), q.quotation_number, '') || ': won by '
            || (select full_name from profiles where id = p_won_by) || ' (chosen at job card; automatic would have been '
            || coalesce((select full_name from profiles where id = order_credit_default(p_quotation)), '—') || ')');
  end if;
  return res;
end $$;

-- Re-credit many orders at once
create or replace function set_order_credits_bulk(p_quotations uuid[], p_won_by uuid, p_note text)
returns int language plpgsql security definer set search_path = public as $$
declare
  why text := nullif(btrim(coalesce(p_note, '')), '');
  qid uuid; q quotation_requests%rowtype; old order_credits%rowtype; n int := 0; jobs text[] := '{}';
begin
  if not is_manager() then raise exception 'Only the CEO or an admin manager can change who won an order.'; end if;
  if p_won_by is null or not exists (select 1 from profiles where id = p_won_by) then raise exception 'Choose who won the orders.'; end if;
  if why is null or length(why) < 3 then raise exception 'Say why (e.g. "closed by the BDM, not the follow-up person").'; end if;
  if coalesce(array_length(p_quotations, 1), 0) = 0 then raise exception 'Tick at least one order.'; end if;
  if array_length(p_quotations, 1) > 500 then raise exception 'At most 500 orders at a time.'; end if;
  foreach qid in array p_quotations loop
    select * into q from quotation_requests where id = qid;
    continue when not found or q.project_id is null;
    select * into old from order_credits where quotation_id = qid;
    continue when found and old.won_by is not distinct from p_won_by;
    insert into order_credits (quotation_id, won_by, lead_by, auto, note, set_by, set_at)
    values (qid, p_won_by, old.lead_by, false, left(why, 300), auth.uid(), now())
    on conflict (quotation_id) do update set won_by = excluded.won_by, auto = false,
      note = excluded.note, set_by = excluded.set_by, set_at = excluded.set_at;
    insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'order_credit', 'quotation_requests', qid,
            coalesce(q.job_number, q.quotation_number, '') || ': won by ' || coalesce((select full_name from profiles where id = old.won_by), '—')
            || ' → ' || (select full_name from profiles where id = p_won_by) || '. ' || why);
    n := n + 1; jobs := jobs || coalesce(q.job_number, q.quotation_number, '');
    old := null;
  end loop;
  if n > 0 then
    insert into notifications (user_id, type, title, message, link)
    values (p_won_by, 'order_won', '🏆 ' || n || ' order' || case when n = 1 then '' else 's' end || ' credited to you',
            left(array_to_string(jobs, ', '), 200) || '. ' || why, '/staff/insights');
  end if;
  return n;
end $$;

-- Orders won per person, now with who/why per order and an edit flag for managers
create or replace function order_wins(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare mgr boolean := is_manager();
begin
  if not is_staff() then raise exception 'Staff only.'; end if;
  return (
    with won as (
      select q.id, q.created_by, q.assigned_engineer_id, q.assigned_sales_id, q.source, oc.won_by, oc.lead_by, oc.auto, oc.note,
             p.job_number, coalesce(p.customer_name, p.name) as customer, p.capacity_kwp as kw, p.order_value as value,
             (job_card_won_at(p) at time zone 'Asia/Kolkata') as at_ist
        from order_credits oc join quotation_requests q on q.id = oc.quotation_id join projects p on p.id = q.project_id
       where p.onboarded_at is null and job_card_won_at(p) is not null
         and (job_card_won_at(p) at time zone 'Asia/Kolkata')::date between p_from and p_to
    ), ids as (
      select won_by as id from won union select lead_by from won union select assigned_engineer_id from won
      union select assigned_sales_id from won
      union select f.created_by from quotation_follow_ups f where f.quotation_id in (select id from won)
    )
    select jsonb_build_object(
      'can_edit', mgr,
      'people', (select coalesce(jsonb_agg(x order by (x->>'won')::int desc, (x->>'follow_ups')::int desc, x->>'name'), '[]'::jsonb) from (
          select jsonb_build_object('id', pr.id, 'name', pr.full_name, 'designation', pr.designation,
            'won', (select count(*) from won w where w.won_by = pr.id),
            'kw', (select coalesce(sum(kw), 0) from won w where w.won_by = pr.id),
            'value', case when mgr then (select coalesce(sum(value), 0) from won w where w.won_by = pr.id) end,
            'leads', (select count(*) from won w where w.lead_by = pr.id),
            'site_visits', (select count(*) from won w where w.assigned_engineer_id = pr.id),
            'quotations', (select count(*) from won w where w.assigned_sales_id = pr.id),
            'follow_ups', (select count(*) from quotation_follow_ups f where f.created_by = pr.id and f.quotation_id in (select id from won))) as x
            from profiles pr where pr.id in (select id from ids where id is not null)) t),
      'orders', (select coalesce(jsonb_agg(jsonb_build_object('quotation_id', w.id, 'job_number', w.job_number, 'customer', w.customer, 'kw', w.kw,
                   'value', case when mgr then w.value end, 'at', w.at_ist, 'source', w.source, 'auto', w.auto,
                   'won_by_id', w.won_by, 'won_by', (select full_name from profiles where id = w.won_by),
                   'why', case when w.auto then order_credit_reason(w.id, w.won_by) else w.note end,
                   'lead_by', (select full_name from profiles where id = w.lead_by))
                 order by w.at_ist desc), '[]'::jsonb) from won w),
      'not_credited', (select count(*) from won where won_by is null)));
end $$;

revoke all on function order_credit_reason(uuid, uuid), order_credit_suggest(uuid), convert_quotation_with_credit(uuid, uuid),
  set_order_credits_bulk(uuid[], uuid, text), order_wins(date, date) from public, anon;
grant execute on function order_credit_suggest(uuid), convert_quotation_with_credit(uuid, uuid),
  set_order_credits_bulk(uuid[], uuid, text), order_wins(date, date) to authenticated;

-- ═══════════════════════════════════════════════════════════════
-- order_credit_v1.sql — Who won each order, and the trail of everyone who worked on it
--
--   * order_credits: one row per quotation that got a job card.
--       won_by  = the person credited with winning (closing) the order
--       lead_by = the person who brought / logged the lead (empty for website enquiries)
--     Filled in automatically when the job card is created: the follow-up person on the quotation, else whoever
--     logged the most follow-ups, else the person who prepared the quotation, else whoever logged the enquiry.
--     The credited person is told. Existing job cards are filled in the same way (without alerts).
--   * set_order_credit: the CEO or admin manager corrects the credit, with a reason (audit log, alert).
--   * order_trail(quotation): enquiry → site visit → quotation → follow-ups → hot → accepted → job card, with names
--     and times, for anyone who can open the quotation.
--   * order_wins(from, to): orders won per person, kW, leads brought, site visits, quotations prepared and
--     follow-ups on won orders, and the list of orders. Order values only for the CEO / admin managers.
-- Needs business_target_v1.sql (job_card_won_at). Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists order_credits (
  quotation_id uuid primary key references quotation_requests(id) on delete cascade,
  won_by       uuid references profiles(id) on delete set null,
  lead_by      uuid references profiles(id) on delete set null,
  auto         boolean not null default true,
  note         text,
  set_by       uuid references profiles(id) on delete set null,
  set_at       timestamptz not null default now()
);
create index if not exists order_credits_won_by on order_credits (won_by);
alter table order_credits enable row level security;
drop policy if exists "order_credits_read" on order_credits;
create policy "order_credits_read" on order_credits for select using (is_staff());
revoke insert, update, delete on order_credits from anon, authenticated;
grant select on order_credits to authenticated;

-- The automatic credit for a quotation
create or replace function order_credit_default(p_quotation uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select q.follow_up_manager_id from quotation_requests q where q.id = p_quotation and exists (select 1 from profiles where id = q.follow_up_manager_id)),
    (select f.created_by from quotation_follow_ups f join profiles pr on pr.id = f.created_by
      where f.quotation_id = p_quotation group by f.created_by order by count(*) desc, max(f.created_at) desc limit 1),
    (select q.assigned_sales_id from quotation_requests q where q.id = p_quotation and exists (select 1 from profiles where id = q.assigned_sales_id)),
    (select q.created_by from quotation_requests q where q.id = p_quotation and exists (select 1 from profiles where id = q.created_by)))
$$;

-- When a quotation gets its job card, credit the order and tell the person
create or replace function order_credit_on_job_card()
returns trigger language plpgsql security definer set search_path = public as $$
declare w uuid; l uuid;
begin
  if new.project_id is not null and old.project_id is null then
    w := order_credit_default(new.id);
    l := case when exists (select 1 from profiles where id = new.created_by) then new.created_by end;
    insert into order_credits (quotation_id, won_by, lead_by, auto) values (new.id, w, l, true)
    on conflict (quotation_id) do nothing;
    if w is not null then
      insert into notifications (user_id, type, title, message, link)
      values (w, 'order_won', '🏆 Order won: credited to you',
              coalesce(new.job_number, '') || ' · ' || coalesce(new.customer_name, '') || '. Great work!', '/staff/quotations/' || new.id);
    end if;
  end if;
  return new;
end $$;
drop trigger if exists order_credit_on_job_card on quotation_requests;
create trigger order_credit_on_job_card after update of project_id on quotation_requests
  for each row execute function order_credit_on_job_card();

-- Fill in orders that already have a job card
insert into order_credits (quotation_id, won_by, lead_by, auto)
select q.id, order_credit_default(q.id), case when exists (select 1 from profiles where id = q.created_by) then q.created_by end, true
  from quotation_requests q where q.project_id is not null
on conflict (quotation_id) do nothing;

-- CEO / admin manager corrects the credit
create or replace function set_order_credit(p_quotation uuid, p_won_by uuid, p_lead_by uuid, p_note text)
returns void language plpgsql security definer set search_path = public as $$
declare q quotation_requests%rowtype; old order_credits%rowtype; why text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not is_manager() then raise exception 'Only the CEO or an admin manager can change who won an order.'; end if;
  select * into q from quotation_requests where id = p_quotation;
  if not found then raise exception 'Quotation not found.'; end if;
  if q.project_id is null then raise exception 'The order is credited once the job card is created.'; end if;
  if p_won_by is null then raise exception 'Choose who won the order.'; end if;
  if not exists (select 1 from profiles where id = p_won_by) then raise exception 'Staff member not found.'; end if;
  if p_lead_by is not null and not exists (select 1 from profiles where id = p_lead_by) then raise exception 'Staff member not found.'; end if;
  if why is null or length(why) < 3 then raise exception 'Say why (e.g. "closed the deal at the site meeting").'; end if;
  select * into old from order_credits where quotation_id = p_quotation;
  insert into order_credits (quotation_id, won_by, lead_by, auto, note, set_by, set_at)
  values (p_quotation, p_won_by, p_lead_by, false, left(why, 300), auth.uid(), now())
  on conflict (quotation_id) do update set won_by = excluded.won_by, lead_by = excluded.lead_by, auto = false,
    note = excluded.note, set_by = excluded.set_by, set_at = excluded.set_at;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'order_credit', 'quotation_requests', p_quotation,
          coalesce(q.job_number, q.quotation_number, '') || ': won by ' || coalesce((select full_name from profiles where id = old.won_by), '—')
          || ' → ' || (select full_name from profiles where id = p_won_by) || '. ' || why);
  if p_won_by is distinct from old.won_by then
    insert into notifications (user_id, type, title, message, link)
    values (p_won_by, 'order_won', '🏆 Order credited to you', coalesce(q.job_number, '') || ' · ' || coalesce(q.customer_name, '') || '. ' || why,
            '/staff/quotations/' || q.id);
  end if;
end $$;

-- The trail of an order (runs with the caller's rights: only for quotations they can open)
create or replace function order_trail(p_quotation uuid)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  q  quotation_requests%rowtype;
  oc order_credits%rowtype;
  nm jsonb;
begin
  select * into q from quotation_requests where id = p_quotation;
  if not found then return null; end if;
  select * into oc from order_credits where quotation_id = p_quotation;
  return jsonb_build_object(
    'has_job_card', q.project_id is not null, 'job_number', q.job_number,
    'credit', case when oc.quotation_id is null then null else jsonb_build_object(
        'won_by', oc.won_by, 'won_by_name', (select full_name from profiles where id = oc.won_by),
        'lead_by', oc.lead_by, 'lead_by_name', (select full_name from profiles where id = oc.lead_by),
        'auto', oc.auto, 'note', oc.note, 'set_by_name', (select full_name from profiles where id = oc.set_by), 'set_at', oc.set_at) end,
    'steps', jsonb_build_array(
      jsonb_build_object('step', 'enquiry', 'who', (select full_name from profiles where id = q.created_by), 'at', q.created_at,
                         'detail', coalesce(q.source, '') || coalesce(' · referred by ' || (select coalesce(customer_name, name) from projects where id = q.referred_by_project), '')),
      jsonb_build_object('step', 'site_visit', 'who', (select full_name from profiles where id = q.assigned_engineer_id),
                         'given_by', (select full_name from profiles where id = q.engineer_given_by), 'at', q.site_visit_done_at),
      jsonb_build_object('step', 'quotation', 'who', (select full_name from profiles where id = q.assigned_sales_id),
                         'given_by', (select full_name from profiles where id = q.sales_given_by), 'at', q.approved_at, 'detail', q.approved_by_name),
      jsonb_build_object('step', 'follow_up', 'who', (select full_name from profiles where id = q.follow_up_manager_id),
                         'given_by', (select full_name from profiles where id = q.follow_up_given_by),
                         'at', (select max(created_at) from quotation_follow_ups where quotation_id = q.id),
                         'detail', (select string_agg(n || ' ×' || c, ', ' order by c desc) from (
                                      select coalesce(pr.full_name, f.created_by_name, '?') n, count(*) c from quotation_follow_ups f
                                        left join profiles pr on pr.id = f.created_by where f.quotation_id = q.id group by 1) t)),
      jsonb_build_object('step', 'hot', 'who', (select coalesce(pr.full_name, f.created_by_name) from quotation_follow_ups f left join profiles pr on pr.id = f.created_by
                                                 where f.quotation_id = q.id and f.temperature = 'hot' order by f.created_at desc limit 1),
                         'at', case when q.lead_temperature = 'hot' then q.lead_temperature_at end),
      jsonb_build_object('step', 'accepted', 'who', (select h.changed_by_name from quotation_status_history h where h.quotation_id = q.id and h.to_status = 'customer_accepted' order by h.created_at desc limit 1),
                         'at', (select h.created_at from quotation_status_history h where h.quotation_id = q.id and h.to_status = 'customer_accepted' order by h.created_at desc limit 1),
                         'detail', concat_ws(' · ', q.accepted_by_name, q.accepted_via)),
      jsonb_build_object('step', 'job_card', 'who', (select full_name from profiles where id = q.converted_by), 'at', q.converted_at, 'detail', q.job_number)),
    -- everyone who worked on it, for the "won by" picker
    'people', (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.full_name) order by pr.full_name), '[]'::jsonb)
                 from profiles pr where pr.id in (q.created_by, q.assigned_engineer_id, q.assigned_sales_id, q.follow_up_manager_id, oc.won_by, oc.lead_by)
                    or pr.id in (select created_by from quotation_follow_ups where quotation_id = q.id)));
end $$;

-- Orders won per person in a period (job card date, IST)
create or replace function order_wins(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare mgr boolean := is_manager();
begin
  if not is_staff() then raise exception 'Staff only.'; end if;
  return (
    with won as (
      select q.id, q.created_by, q.assigned_engineer_id, q.assigned_sales_id, q.source, oc.won_by, oc.lead_by, oc.auto,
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
                   'won_by', (select full_name from profiles where id = w.won_by), 'lead_by', (select full_name from profiles where id = w.lead_by))
                 order by w.at_ist desc), '[]'::jsonb) from won w),
      'not_credited', (select count(*) from won where won_by is null)));
end $$;

revoke all on function order_credit_default(uuid), set_order_credit(uuid, uuid, uuid, text), order_trail(uuid), order_wins(date, date) from public, anon;
grant execute on function set_order_credit(uuid, uuid, uuid, text), order_trail(uuid), order_wins(date, date) to authenticated;

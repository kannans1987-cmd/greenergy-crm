-- ═══════════════════════════════════════════════════════════════
-- quotation_merge_v1.sql
-- Duplicate enquiries / quotations: find them, merge them, or mark "not duplicates" (2 Dec 2026).
--   · quotation_duplicates(): groups of enquiries with the same mobile (last 10 digits) or the same
--     EB consumer number. Groups marked "not duplicates" are hidden until a new entry joins them.
--   · merge_quotations(keep, duplicate, reason): moves the duplicate's comments, follow-ups, stage
--     history, change requests, documents, payments, referral reward and (CEO) attendance links to the
--     one kept, fills the kept one's empty contact / site details from the duplicate, notes it on the
--     kept one, keeps a full copy in the audit log, then deletes the duplicate.
--     A quotation with a job card is never merged away (keep that one instead).
--   · Who: the CEO, or staff the CEO gave "Quotations: edit & delete" (same as delete).
-- Needs quotation_access_v1.sql, growth_v1.sql and quotation_view_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists quotation_dup_dismissed (
  match_key    text primary key,
  dismissed_by uuid references profiles(id) on delete set null,
  dismissed_at timestamptz not null default now()
);
alter table quotation_dup_dismissed enable row level security;   -- only through the functions below

create or replace function mobile10(p text)
returns text language sql immutable as $$
  select nullif(right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 10), '');
$$;

create or replace function quotation_duplicates()
returns table (match_type text, match_value text, match_key text, ids uuid[])
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not can_manage_quotations() then
    raise exception 'Only the CEO, or staff the CEO gave "Quotations: edit & delete", can see duplicates.';
  end if;
  return query
  with g as (
    select 'mobile'::text as t, mobile10(q.mobile) as v, array_agg(q.id order by q.created_at) as a
      from quotation_requests q where length(mobile10(q.mobile)) = 10
      group by mobile10(q.mobile) having count(*) > 1
    union all
    select 'eb_number', upper(regexp_replace(q.eb_consumer_number, '[\s\-/]', '', 'g')), array_agg(q.id order by q.created_at)
      from quotation_requests q where length(regexp_replace(coalesce(q.eb_consumer_number, ''), '[\s\-/]', '', 'g')) >= 4
      group by upper(regexp_replace(q.eb_consumer_number, '[\s\-/]', '', 'g')) having count(*) > 1
  ), k as (
    select g.t, g.v, g.t || ':' || g.v || ':' || md5(array_to_string(g.a, ',')) as key, g.a from g
  )
  select k.t, k.v, k.key, k.a from k
   where not exists (select 1 from quotation_dup_dismissed d where d.match_key = k.key)
   order by k.t desc, k.v;
end;$$;
revoke all on function quotation_duplicates() from public, anon;
grant execute on function quotation_duplicates() to authenticated;

create or replace function quotation_dup_dismiss(p_key text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not can_manage_quotations() then
    raise exception 'Only the CEO, or staff the CEO gave "Quotations: edit & delete", can do this.';
  end if;
  insert into quotation_dup_dismissed (match_key, dismissed_by) values (left(p_key, 300), auth.uid())
    on conflict (match_key) do nothing;
end;$$;
revoke all on function quotation_dup_dismiss(text) from public, anon;
grant execute on function quotation_dup_dismiss(text) to authenticated;

create or replace function merge_quotations(p_keep uuid, p_dup uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  k quotation_requests%rowtype; d quotation_requests%rowtype;
  who text; n int; moved jsonb := '{}'::jsonb; why text := nullif(btrim(left(coalesce(p_reason, ''), 500)), '');
begin
  if auth.uid() is null or not can_manage_quotations() then
    raise exception 'Only the CEO, or staff the CEO gave "Quotations: edit & delete", can merge quotations.';
  end if;
  if p_keep is null or p_dup is null or p_keep = p_dup then raise exception 'Choose two different quotations.'; end if;
  perform 1 from quotation_requests where id in (p_keep, p_dup) order by id for update;
  select * into k from quotation_requests where id = p_keep;
  if not found then raise exception 'The quotation to keep was not found.'; end if;
  select * into d from quotation_requests where id = p_dup;
  if not found then raise exception 'That duplicate was not found. It may already be merged or deleted.'; end if;
  if d.project_id is not null or d.job_number is not null or d.status = 'project_created'
     or exists (select 1 from projects where quotation_id = d.id) then
    raise exception '% has a job card (%), so it cannot be merged away. Keep % and merge the other one into it.',
      d.quotation_number, coalesce(d.job_number, 'project'), d.quotation_number;
  end if;
  select full_name into who from profiles where id = auth.uid();

  -- History and links move to the one kept
  update quotation_comments         set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('comments', n);
  update quotation_follow_ups       set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('follow_ups', n);
  update quotation_status_history   set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('stage_history', n);
  update quotation_change_requests  set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('change_requests', n);
  update project_documents          set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('documents', n);
  update project_payments           set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('payments', n);
  if not exists (select 1 from referral_rewards where quotation_id = k.id) then
    update referral_rewards set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('referral_reward', n);
  end if;
  if is_admin() then   -- attendance rows can only be edited by the CEO (attendance_guard)
    update attendance set quotation_id = k.id where quotation_id = d.id; get diagnostics n = row_count; moved := moved || jsonb_build_object('site_visits', n);
  end if;

  -- Fill what the kept one is missing (contact, bill, roof, site visit, people). Prices and stage are never copied.
  -- A quotation with a job card is locked, so only its history is merged.
  if k.status <> 'project_created' then
    update quotation_requests set
      email                    = coalesce(nullif(k.email, ''), d.email),
      address                  = coalesce(nullif(k.address, ''), d.address),
      city                     = coalesce(nullif(k.city, ''), d.city),
      pincode                  = coalesce(nullif(k.pincode, ''), d.pincode),
      eb_consumer_number       = coalesce(nullif(k.eb_consumer_number, ''), d.eb_consumer_number),
      sanctioned_load_kw       = coalesce(k.sanctioned_load_kw, d.sanctioned_load_kw),
      avg_monthly_bill         = coalesce(k.avg_monthly_bill, d.avg_monthly_bill),
      avg_monthly_units        = coalesce(k.avg_monthly_units, d.avg_monthly_units),
      monthly_bill_range       = coalesce(nullif(k.monthly_bill_range, ''), d.monthly_bill_range),
      roof_type                = coalesce(nullif(k.roof_type, ''), d.roof_type),
      available_roof_area_sqft = coalesce(k.available_roof_area_sqft, d.available_roof_area_sqft),
      current_phase            = coalesce(nullif(k.current_phase, ''), d.current_phase),
      eb_bill_url              = coalesce(nullif(k.eb_bill_url, ''), d.eb_bill_url),
      roof_photo_url           = coalesce(nullif(k.roof_photo_url, ''), d.roof_photo_url),
      assigned_sales_id        = coalesce(k.assigned_sales_id, d.assigned_sales_id),
      assigned_engineer_id     = coalesce(k.assigned_engineer_id, d.assigned_engineer_id),
      follow_up_manager_id     = coalesce(k.follow_up_manager_id, d.follow_up_manager_id),
      next_follow_up_date      = coalesce(k.next_follow_up_date, d.next_follow_up_date),
      site_visit_at            = coalesce(k.site_visit_at, d.site_visit_at),
      site_visit_done_at       = coalesce(k.site_visit_done_at, d.site_visit_done_at),
      site_visit_notes         = coalesce(nullif(k.site_visit_notes, ''), d.site_visit_notes),
      site_visit_lat           = coalesce(k.site_visit_lat, d.site_visit_lat),
      site_visit_lng           = coalesce(k.site_visit_lng, d.site_visit_lng),
      first_contact_at         = least(k.first_contact_at, d.first_contact_at),
      follow_up_count          = coalesce(k.follow_up_count, 0) + coalesce(d.follow_up_count, 0),
      referred_by_project      = coalesce(k.referred_by_project, d.referred_by_project),
      group_buy_id             = coalesce(k.group_buy_id, d.group_buy_id),
      notes = case when nullif(btrim(d.notes), '') is null or coalesce(k.notes, '') like '%' || btrim(d.notes) || '%' then k.notes
                   else concat_ws(E'\n\n', nullif(k.notes, ''), '[From ' || d.quotation_number || '] ' || btrim(d.notes)) end
    where id = k.id;
  end if;

  insert into quotation_comments (quotation_id, author_id, author_name, content, is_internal)
  values (k.id, auth.uid(), coalesce(who, 'Staff'),
    'Merged duplicate ' || d.quotation_number || ' (' || d.customer_name || coalesce(', ' || nullif(d.mobile, ''), '')
      || coalesce(', ' || nullif(d.source, ''), '') || ', logged ' || to_char(d.created_at at time zone 'Asia/Kolkata', 'DD Mon YYYY')
      || ', stage ' || d.status || ') into this one.' || coalesce(' Reason: ' || why, ''), true);

  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
  values (auth.uid(), 'quotation_merged', 'quotation_requests', d.id::text,
    'Quotation ' || coalesce(d.quotation_number, '') || ' (' || d.customer_name || ') merged into ' || coalesce(k.quotation_number, '')
      || ' by ' || coalesce(who, 'staff') || coalesce('. Reason: ' || why, ''),
    jsonb_build_object('kept_id', k.id, 'kept_number', k.quotation_number, 'moved', moved, 'reason', why, 'duplicate', to_jsonb(d)));

  -- Line items and costing of the duplicate go with it (its price is in the audit copy).
  -- (The line-item lock does not block this: the parent row is already gone when they are removed.)
  delete from quotation_requests where id = d.id;

  return jsonb_build_object('kept', k.quotation_number, 'kept_id', k.id, 'merged', d.quotation_number, 'moved', moved);
end;$$;
revoke all on function merge_quotations(uuid, uuid, text) from public, anon;
grant execute on function merge_quotations(uuid, uuid, text) to authenticated;

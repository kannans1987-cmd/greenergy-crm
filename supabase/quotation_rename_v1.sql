-- ═══════════════════════════════════════════════════════════════
-- quotation_rename_v1.sql
-- The CEO corrects the customer's name at any stage (3 Dec 2026): waiting for approval, approved,
-- shared, accepted, and after the job card. Prices stay locked; only the name changes.
--   · rename_quotation_customer(quotation, new name, reason): CEO only (role admin). The reason is required.
--   · With a job card, the project and its job cards get the new name too (the project title as well).
--   · An internal comment on the quotation and the audit log keep the old and new names.
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create or replace function rename_quotation_customer(p_id uuid, p_name text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  q     quotation_requests%rowtype;
  nm    text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
  why   text := nullif(btrim(left(coalesce(p_reason, ''), 300)), '');
  who   text := (select full_name from profiles where id = auth.uid());
  pid   uuid;
  projs int := 0;
begin
  if auth.uid() is null or not is_admin() then raise exception 'Only the CEO can change the customer''s name.'; end if;
  if length(nm) < 2 or length(nm) > 120 then raise exception 'Enter the customer''s name (2 to 120 letters).'; end if;
  if why is null or length(why) < 3 then raise exception 'Say why the name is changed (e.g. spelling as on the EB bill).'; end if;

  select * into q from quotation_requests where id = p_id for update;
  if not found then raise exception 'Quotation not found.'; end if;
  if q.customer_name = nm then raise exception 'That is already the customer''s name.'; end if;

  -- A quotation with a job card is locked; this one change is let through (like "Create job card")
  perform set_config('greenergy.converting', 'on', true);
  update quotation_requests set customer_name = nm where id = q.id;
  perform set_config('greenergy.converting', '', true);

  pid := coalesce(q.project_id, (select id from projects where quotation_id = q.id limit 1));
  if pid is not null then
    update projects set customer_name = nm,
           name = case when name like q.customer_name || '%' then nm || substr(name, length(q.customer_name) + 1) else name end
     where id = pid;
    get diagnostics projs = row_count;
    update job_cards set customer_name = nm where project_id = pid and (customer_name is null or customer_name = q.customer_name);
  end if;

  insert into quotation_comments (quotation_id, author_id, author_name, content, is_internal)
  values (q.id, auth.uid(), coalesce(who, 'CEO'),
          'Customer name changed from "' || q.customer_name || '" to "' || nm || '". Reason: ' || why
          || case when projs > 0 then ' (job card updated too)' else '' end, true);
  insert into audit_log (action_by, action_type, target_entity, target_id, description, metadata)
  values (auth.uid(), 'quotation_customer_renamed', 'quotation_requests', q.id::text,
          coalesce(q.quotation_number, '') || ': customer name "' || q.customer_name || '" → "' || nm || '" by ' || coalesce(who, 'CEO') || '. ' || why,
          jsonb_build_object('old', q.customer_name, 'new', nm, 'reason', why, 'status', q.status, 'project_id', pid));

  return jsonb_build_object('old', q.customer_name, 'new', nm, 'project_updated', projs > 0);
end;$$;
revoke all on function rename_quotation_customer(uuid, text, text) from public, anon;
grant execute on function rename_quotation_customer(uuid, text, text) to authenticated;

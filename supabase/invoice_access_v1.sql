-- ═══════════════════════════════════════════════════════════════
-- invoice_access_v1.sql
-- Invoice access for chosen staff, 11 Dec 2026 (e.g. the Sr Admin Manager).
--   · The CEO ticks "Invoices" for a person in User Management (profiles.invoice_access). That person can then
--     do what the admin manager does with project invoices: see them and the monthly register, raise a new
--     invoice, record an old one, cancel one with a reason, and fill in the print details.
--   · Still the CEO's alone: the number series (next number), invoice settings in Business rules, and deleting a
--     wrongly recorded old invoice. Only the CEO can give or take away the tick.
-- Needs project_invoice_v1.sql, project_invoice_old_v1.sql, project_invoice_format_v1.sql and bdm_team_v1.sql.
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table profiles add column if not exists invoice_access boolean not null default false;

create or replace function profile_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null or is_admin() then return new; end if;
  if new.role is distinct from old.role or new.status is distinct from old.status
     or new.price_access is distinct from old.price_access or new.email is distinct from old.email
     or new.approved_by is distinct from old.approved_by
     or new.quotation_access is distinct from old.quotation_access
     or new.quotation_view is distinct from old.quotation_view
     or new.allocation_level is distinct from old.allocation_level
     or new.bdm_team is distinct from old.bdm_team
     or new.invoice_access is distinct from old.invoice_access then
    raise exception 'Only the CEO can change role, status or access rights.';
  end if;
  return new;
end;$$;

-- CEO, admin manager, or active staff the CEO gave invoice access
create or replace function can_invoice()
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager() or exists (select 1 from profiles where id = auth.uid() and status = 'active' and invoice_access);
$$;

-- To invoice a project they must be able to open it: staff with invoice access SEE every project (milestones,
-- payments, team). Changing a project still needs the CEO, admin manager or the appointed officer.
create or replace function can_view_project(p_project uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager()
      or exists (select 1 from projects p where p.id = p_project and p.admin_officer_id = auth.uid())
      or exists (select 1 from project_employees pe where pe.project_id = p_project and pe.employee_id = auth.uid())
      or exists (select 1 from projects p join quotation_requests q on q.id = p.quotation_id
                  where p.id = p_project and q.assigned_sales_id = auth.uid())
      or exists (select 1 from profiles where id = auth.uid() and status = 'active' and invoice_access);
$$;

drop policy if exists "managers_read_project_invoices" on project_invoices;
create policy "managers_read_project_invoices" on project_invoices for select using (can_invoice());

-- The invoice functions check can_invoice() instead of is_manager() (their bodies are otherwise unchanged)
do $$
declare
  f text; src text; n int := 0;
begin
  foreach f in array array[
    'raise_project_invoice(uuid,date,numeric,text,text,text,text,text,boolean)',
    'record_past_invoice(text,date,numeric,text,text,uuid,text,text,text,text,numeric,text,numeric,numeric,numeric,numeric,numeric,numeric)',
    'cancel_project_invoice(uuid,text)',
    'update_invoice_details(uuid,jsonb)',
    'next_invoice_number_preview(date)'] loop
    src := pg_get_functiondef(f::regprocedure);
    if position('is_manager()' in src) = 0 then continue; end if;   -- already changed
    src := replace(src, 'is_manager()', 'can_invoice()');
    src := replace(src, 'Only the CEO or admin manager', 'Only the CEO, the admin manager or staff with invoice access');
    execute src;
    n := n + 1;
  end loop;
  raise notice 'invoice_access_v1: % functions now use can_invoice()', n;
end $$;

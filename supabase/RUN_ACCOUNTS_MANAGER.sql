-- RUN_ACCOUNTS_MANAGER.sql — the Accounts Manager role and checklist, plus the updated help articles.
-- Run once in the Supabase SQL Editor (project mhuljietafrcxrltyygz). Safe to run more than once.

begin;

-- ═══════════════════════════════════════════════════════════════
-- accounts_manager_v1.sql — Accounts Manager role (30 Dec 2026)
--
--  * Accounts Manager = staff with the designation "Accounts Manager" (like Office Assistant): no allocation level,
--    so no leave approval, no giving work as a manager, and no reviewing of other people's checklists.
--    A "Sr / Senior ... Accounts" designation is still the Sr Admin role.
--  * Role Checklist: their own duties and daily / weekly / monthly checks (Tally, GST, TDS, payroll, bank, cash),
--    reviewed by the CEO (some also by the Super Admin). The CEO can change every item on the Role Checklist screen.
--  * Daily Report: required automatically for this designation.
-- Needs role_work_v1.sql and dpr_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table role_items drop constraint if exists role_items_role_key_check;
alter table role_items add constraint role_items_role_key_check
  check (role_key in ('sr_admin', 'jr_admin', 'project_manager', 'office_assistant', 'accounts_manager'));

-- The Guide's role texts (only where the Guide is set up)
do $$ begin
  if to_regclass('public.role_guides') is not null then
    alter table role_guides drop constraint if exists role_guides_role_key_check;
    alter table role_guides add constraint role_guides_role_key_check
      check (role_key in ('ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'accounts_manager',
                          'bdm', 'office_assistant', 'field_crew', 'sales_staff', 'intern', 'staff'));
  end if;
end $$;

create or replace function work_role_auto(p_role text, p_level text, p_designation text)
returns text language sql immutable as $$
  select case
    when coalesce(p_role, '') not in ('employee', 'task_manager') then null
    when coalesce(p_designation, '') ~* 'office\s*(assistant|admin|executive)' then 'office_assistant'
    when coalesce(p_level, '') = 'project' or coalesce(p_designation, '') ~* 'project\s*manager' then 'project_manager'
    when coalesce(p_level, '') = 'senior' or coalesce(p_designation, '') ~* '(^|[^a-z])(sr|senior)\.?\s*(admin|accounts?)' then 'sr_admin'
    when coalesce(p_level, '') = 'junior' or coalesce(p_designation, '') ~* '(^|[^a-z])(jr|junior)\.?\s*admin' then 'jr_admin'
    when coalesce(p_designation, '') ~* '(^|[^a-z])accounts\s*manager' then 'accounts_manager'
    else null end
$$;

create or replace function dpr_auto(p_role text, p_level text, p_designation text)
returns boolean language sql immutable as $$
  select coalesce(p_role, '') = 'task_manager' or coalesce(p_role, '') = 'employee' and (
    coalesce(p_level, '') in ('senior', 'junior', 'project')
    or coalesce(p_designation, '') ~* '(office\s*(assistant|admin|executive)|project\s*manager|(^|[^a-z])accounts\s*manager|(^|[^a-z])(sr|senior|jr|junior)\.?\s*(admin\s*)?manager)')
$$;

-- As in role_work_v1.sql, plus accounts_manager
create or replace function set_work_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  if not is_admin() then raise exception 'Only the CEO can set roles.'; end if;
  if p_role not in ('auto', 'none', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant', 'accounts_manager') then raise exception 'Unknown role.'; end if;
  select full_name into nm from profiles where id = p_user;
  if not found then raise exception 'Staff member not found.'; end if;
  insert into business_settings (key, data) values ('role_work', jsonb_build_object('start_date', ist_today(), 'people', '{}'::jsonb))
  on conflict (key) do nothing;
  update business_settings
     set data = jsonb_set(coalesce(data, '{}'::jsonb), '{people}',
                  case when p_role = 'auto' then coalesce(data -> 'people', '{}'::jsonb) - p_user::text
                       else coalesce(data -> 'people', '{}'::jsonb) || jsonb_build_object(p_user::text, p_role) end),
         updated_by = auth.uid(), updated_at = now()
   where key = 'role_work';
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'work_role', 'profiles', p_user, coalesce(nm, '') || ': role checklist set to ' || p_role);
end $$;
revoke all on function set_work_role(uuid, text) from public, anon;
grant execute on function set_work_role(uuid, text) to authenticated;

-- ── Duties and checks: the accounts part of the Sr Admin cum Accounts Manager checklist ──
insert into role_items (seed_key, role_key, kind, sort, title, proof, reviewer, frequency, due_day)
select v.* from (values
 ('am.d01', 'accounts_manager', 'duty', 1,  'Books of accounts in Tally: sales, purchase, journal, cash and bank entries, with month-end closing', null, null, 'daily', null::int),
 ('am.d02', 'accounts_manager', 'duty', 2,  'GST compliance: correct 70:30 split on supply-and-install invoices (70% at 5%, 30% at 18%), GSTR-1 and GSTR-3B filing, and input tax credit matching with GSTR-2B', null, null, 'daily', null),
 ('am.d03', 'accounts_manager', 'duty', 3,  'E-way bills for material movement to sites, and e-invoicing once turnover crosses the applicable limit', null, null, 'daily', null),
 ('am.d04', 'accounts_manager', 'duty', 4,  'TDS deduction, deposit, quarterly returns and issue of Form 16/16A', null, null, 'daily', null),
 ('am.d05', 'accounts_manager', 'duty', 5,  'Payroll: salary processing from verified attendance, and PF, ESI and professional tax compliance', null, null, 'daily', null),
 ('am.d06', 'accounts_manager', 'duty', 6,  'Bank reconciliation, and cash and petty cash control with vouchers', null, null, 'daily', null),
 ('am.d07', 'accounts_manager', 'duty', 7,  'Accounts receivable: follow-up of customer dues, bank loan disbursements and balance payments', null, null, 'daily', null),
 ('am.d08', 'accounts_manager', 'duty', 8,  'Accounts payable: verification of supplier bills against purchase orders and deliveries, and vendor payment scheduling', null, null, 'daily', null),
 ('am.d09', 'accounts_manager', 'duty', 9,  'Project-wise cost tracking (material, labour, transport and liaison expenses for each site)', null, null, 'daily', null),
 ('am.d10', 'accounts_manager', 'duty', 10, 'Cash flow planning, weekly fund position report and monthly MIS report to management', null, null, 'daily', null),
 ('am.d11', 'accounts_manager', 'duty', 11, 'Coordination with the auditor and CA for statutory audit, income tax returns and year-end finalisation of accounts', null, null, 'daily', null),
 ('am.d12', 'accounts_manager', 'duty', 12, 'Statutory compliance calendar maintenance and on-time payment of all statutory dues', null, null, 'daily', null),
 ('am.d13', 'accounts_manager', 'duty', 13, 'Other tasks assigned by management. Reports to: CEO', null, null, 'daily', null),
 ('am.c01', 'accounts_manager', 'check', 1,  'Cash in hand counted and matched with the cash book', 'Cash book and signed vouchers (closing cash ₹ and voucher nos.)', 'ceo_super', 'daily', null),
 ('am.c02', 'accounts_manager', 'check', 2,  'Bank balances checked and all bank transactions of the day entered in Tally', 'Bank statement matched with Tally (closing balance)', 'ceo_super', 'daily', null),
 ('am.c03', 'accounts_manager', 'check', 3,  'All sales, purchase, receipt, payment and journal entries of the day posted in Tally', 'Day book printout (no. of entries)', 'ceo_super', 'daily', null),
 ('am.c04', 'accounts_manager', 'check', 4,  'GST invoices issued today checked for the 70:30 split, GSTIN and HSN/SAC codes', 'Invoice copies (invoice numbers)', 'ceo_super', 'daily', null),
 ('am.c05', 'accounts_manager', 'check', 5,  'E-way bills generated for all material sent to sites today', 'E-way bill numbers', 'ceo_super', 'daily', null),
 ('am.c06', 'accounts_manager', 'check', 6,  'Customer payments received and receipts issued; overdue customers followed up', 'Collection list and receipt numbers', 'ceo', 'daily', null),
 ('am.c07', 'accounts_manager', 'check', 7,  'Supplier payments made only against approved bills and purchase orders', 'Payment list with approvals (PO / bill nos.)', 'ceo', 'daily', null),
 ('am.c08', 'accounts_manager', 'check', 8,  'Fund position: closing cash and bank balance, and payments due in the next 7 days', 'Fund position sheet', 'ceo', 'daily', null),
 ('am.c09', 'accounts_manager', 'check', 9,  'Statutory due dates in the next 7 days checked (GST, TDS, PF, ESI)', 'Compliance calendar', 'ceo_super', 'daily', null),
 ('am.w01', 'accounts_manager', 'check', 20, 'Weekly fund position and cash flow plan for next week sent to management', 'Fund position report', 'ceo', 'weekly', 6),
 ('am.m01', 'accounts_manager', 'check', 30, 'Bank reconciliation for last month completed', 'Bank reconciliation statement', 'ceo_super', 'monthly', 5),
 ('am.m02', 'accounts_manager', 'check', 31, 'TDS for last month deposited', 'Challan numbers', 'ceo_super', 'monthly', 7),
 ('am.m03', 'accounts_manager', 'check', 32, 'Salaries for last month processed from verified attendance and paid', 'Payroll sheet and bank transfer reference', 'ceo', 'monthly', 7),
 ('am.m04', 'accounts_manager', 'check', 33, 'Month-end closing in Tally and monthly MIS report (sales, collections, outstanding dues, project costs)', 'MIS report', 'ceo', 'monthly', 10),
 ('am.m05', 'accounts_manager', 'check', 34, 'GSTR-1 filed for last month', 'ARN number', 'ceo_super', 'monthly', 11),
 ('am.m06', 'accounts_manager', 'check', 35, 'PF and ESI for last month paid', 'Challan numbers', 'ceo_super', 'monthly', 15),
 ('am.m07', 'accounts_manager', 'check', 36, 'GSTR-3B filed and input tax credit matched with GSTR-2B', 'ARN number and ITC reconciliation', 'ceo_super', 'monthly', 20)
) as v (seed_key, role_key, kind, sort, title, proof, reviewer, frequency, due_day)
on conflict (seed_key) do nothing;   -- never overwrites the CEO's changes

-- ── Help articles that mention the role ──
insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('daily-routine-in-crm', 'en', 'policy', 'Your day in the CRM', $h$# Your day in the CRM

What the CRM expects every working day. What applies to you depends on your role:

1. **Clock In** on **Attendance** when you start, and **Clock Out** when you leave. Site crew clock in again at each site.
2. Check **My Tasks** and the **Dashboard**: work given to you, and for givers, tasks under **To confirm**.
3. Keep your tasks moving: **Doing** when you start, **Completion Notes** as you go, **Done** when finished.
4. Field work: fill in your **field job card** (**Add Daily Log** and the other tabs) on **Job Cards**.
5. Project officers and the Project Manager: keep the project's **milestones** up to date.
6. **Daily Report**: admin managers, Sr / Jr Admin Managers, Project Managers and office staff write one every day.
7. **Role Checklist**: the Sr Admin, Jr Admin, Project Manager, Accounts Manager and Office Assistant tick their daily checks with proof.

<TO FILL: start and end times for each role, and anything else expected every day.>$h$, array[]::text[], array[]::text[], array['daily routine', 'every day', 'start of day', 'end of day', 'what to do', 'தினமும்']::text[], true, 30, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('daily-report', 'en', 'screen_guide', 'Daily Report (DPR)', $h$# Daily Report (DPR)

Who writes one: admin managers, Sr / Jr Admin Managers, Project Managers, and staff whose designation is office assistant / office admin / project manager / Sr or Jr manager. The CEO can switch it on or off for anyone in **User Management**. Field crew do not write one; their day is planned in tasks.

1. Open **Daily Report**.
2. Fill in:
   - **Work done** (required, at least a line). **Your tasks for this day:** lists your tasks, and **Add them to “Work done”** copies them in.
   - **Calls, visits & follow-ups**
   - **Problems / pending**
   - **Plan for tomorrow** (required)
   - **Help needed**
3. Send it. A report can be written for today or yesterday only. After **8:00 PM** it is marked **Late**.
4. A reviewer either marks it **OK, reviewed**, which locks it, or uses **Send back to correct** with a comment. If it comes back, **Correct it and send again.**

Reviewers: the CEO always, plus anyone the CEO ticks. Otherwise the admin managers and Sr Admin Managers review automatically. Nobody reviews their own report. Sundays and approved full-day leave are never counted as missing.$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'accounts_manager', 'office_assistant']::text[], array['/staff/daily-report']::text[], array['daily report', 'DPR', 'report', 'work done', 'plan for tomorrow', 'late', 'review', 'send back']::text[], false, 31, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('role-checklist', 'en', 'screen_guide', 'Role Checklist', $h$# Role Checklist

For the five key roles: **Sr Admin cum Accounts Manager**, **Jr Admin Manager**, **Project Manager**, **Accounts Manager** and **Office Assistant**.

- **My role** lists your duties.
- The checklist lists what to do daily, weekly (on a set weekday) or monthly (by a set date), and the proof to show for each item.
- For each item mark **Done** (with proof), **Not applicable** or **Not done** (with the reason), then **Save checklist**. Entries can be made for today or yesterday only.
- A reviewer marks each entry OK or sends it back with a reason. An entry reviewed OK is locked.
- The CEO can reword, add, switch off or re-assign items, and decides who follows which role.$h$, array['ceo', 'super_admin', 'sr_admin', 'jr_admin', 'project_manager', 'accounts_manager', 'office_assistant']::text[], array['/staff/role-work']::text[], array['role checklist', 'duties', 'my role', 'checks', 'proof', 'daily', 'weekly', 'monthly']::text[], false, 32, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

commit;

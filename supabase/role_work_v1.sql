-- ═══════════════════════════════════════════════════════════════
-- role_work_v1.sql — Key roles: duties, daily / weekly / monthly checklist with proof, review, CEO tracking
--
-- Four key roles: Sr Admin cum Accounts Manager (sr_admin), Jr Admin Manager (jr_admin), Project Manager
-- (project_manager) and Office Assistant (office_assistant).
--   * role_items: each role's duties (kind 'duty', shown as "My role") and checks (kind 'check'):
--     what to do, the proof to show, who reviews it, and how often (daily; weekly on a weekday; monthly by a date).
--     Seeded from the role document; the CEO can reword, add, switch off or re-assign any item.
--   * Who follows which role: automatic from designation / level, or as the CEO sets (business_settings 'role_work').
--   * role_checks: one entry per person, item and period (the day, the week from Monday, or the month):
--     Done (with proof) / Not applicable / Not done (with reason). Today or yesterday only. Locked once reviewed OK.
--   * Reviewers mark each entry OK or send it back (with a reason; the person is told). Reviewer types: CEO,
--     Super admin, CEO and Super admin, Auditor (staff whose designation says auditor), Sr Admin, Project manager,
--     Jr Admin. The CEO can review everything and sees every person, day and month (role_tracker, role_tracker_month).
-- Sundays and approved full-day leave are never counted as missing. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

insert into business_settings (key, data) values ('role_work', jsonb_build_object('start_date', ist_today(), 'people', '{}'::jsonb))
on conflict (key) do nothing;

create table if not exists role_items (
  id         uuid primary key default gen_random_uuid(),
  role_key   text not null check (role_key in ('sr_admin', 'jr_admin', 'project_manager', 'office_assistant')),
  kind       text not null check (kind in ('duty', 'check')),
  sort       int not null default 0,
  title      text not null,
  proof      text,
  reviewer   text check (reviewer in ('ceo', 'super_admin', 'ceo_super', 'auditor', 'sr_admin', 'project_manager', 'jr_admin')),
  frequency  text not null default 'daily' check (frequency in ('daily', 'weekly', 'monthly')),
  due_day    int,                         -- weekly: 1 = Monday … 7 = Sunday; monthly: day of the month
  active     boolean not null default true,
  seed_key   text unique,                 -- seeded rows (the CEO's edits are kept when this file runs again)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table role_items enable row level security;
drop policy if exists "role_items_read" on role_items;
create policy "role_items_read" on role_items for select using (is_staff());
revoke insert, update, delete on role_items from anon, authenticated;
grant select on role_items to authenticated;

create table if not exists role_checks (
  id            uuid primary key default gen_random_uuid(),
  employee_id   uuid not null references profiles(id) on delete cascade,
  item_id       uuid not null references role_items(id) on delete cascade,
  period_start  date not null,            -- daily: the day; weekly: the Monday; monthly: the 1st
  done_on       date not null,
  status        text not null check (status in ('done', 'na', 'not_done')),
  proof         text,
  note          text,
  late          boolean not null default false,
  submitted_at  timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  review_status text check (review_status in ('ok', 'redo')),
  review_note   text,
  reviewed_by   uuid references profiles(id) on delete set null,
  reviewed_at   timestamptz,
  unique (employee_id, item_id, period_start)
);
create index if not exists role_checks_period on role_checks (period_start);

-- ── Who follows which role ──
create or replace function work_role_auto(p_role text, p_level text, p_designation text)
returns text language sql immutable as $$
  select case
    when coalesce(p_role, '') not in ('employee', 'task_manager') then null
    when coalesce(p_designation, '') ~* 'office\s*(assistant|admin|executive)' then 'office_assistant'
    when coalesce(p_level, '') = 'project' or coalesce(p_designation, '') ~* 'project\s*manager' then 'project_manager'
    when coalesce(p_level, '') = 'senior' or coalesce(p_designation, '') ~* '(^|[^a-z])(sr|senior)\.?\s*(admin|accounts?)' then 'sr_admin'
    when coalesce(p_level, '') = 'junior' or coalesce(p_designation, '') ~* '(^|[^a-z])(jr|junior)\.?\s*admin' then 'jr_admin'
    else null end
$$;

create or replace function work_role(p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select case when ov is null or ov = 'auto' then work_role_auto(pr.role, pr.allocation_level, pr.designation) else nullif(ov, 'none') end
    from profiles pr
    left join lateral (select data -> 'people' ->> p_user::text as ov from business_settings where key = 'role_work') s on true
   where pr.id = p_user and pr.status = 'active'
$$;

-- Period an entry belongs to, and the date a weekly / monthly item is due
create or replace function rw_period(p_freq text, d date)
returns date language sql immutable as $$
  select case p_freq when 'weekly' then d - (extract(isodow from d)::int - 1)
                     when 'monthly' then date_trunc('month', d)::date else d end
$$;
create or replace function rw_due(p_freq text, p_due int, d date)
returns date language sql immutable as $$
  select case p_freq
    when 'weekly'  then rw_period('weekly', d) + (least(greatest(coalesce(p_due, 6), 1), 7) - 1)
    when 'monthly' then least(date_trunc('month', d)::date + (least(greatest(coalesce(p_due, 28), 1), 31) - 1),
                              (date_trunc('month', d) + interval '1 month - 1 day')::date)
    else d end
$$;

-- Can I review items of this reviewer type?
create or replace function rw_can_review(p_reviewer text)
returns boolean language sql stable security definer set search_path = public as $$
  select is_ceo() or exists (select 1 from profiles p where p.id = auth.uid() and p.status = 'active' and (
           (coalesce(p.super_admin, false) and p_reviewer in ('super_admin', 'ceo_super'))
        or (p_reviewer = 'auditor' and coalesce(p.designation, '') ~* 'audit')
        or (p_reviewer in ('sr_admin', 'project_manager', 'jr_admin') and work_role(p.id) = p_reviewer)))
$$;

-- Sees everyone's checklists: CEO / Super admin, auditors, Sr Admin, Project manager, Jr Admin
create or replace function rw_viewer()
returns boolean language sql stable security definer set search_path = public as $$
  select is_admin() or exists (select 1 from profiles p where p.id = auth.uid() and p.status = 'active'
           and (coalesce(p.designation, '') ~* 'audit' or work_role(p.id) in ('sr_admin', 'project_manager', 'jr_admin')))
$$;

grant execute on function work_role_auto(text, text, text), work_role(uuid), rw_period(text, date), rw_due(text, int, date),
  rw_can_review(text), rw_viewer() to authenticated;

alter table role_checks enable row level security;
drop policy if exists "role_checks_read" on role_checks;
create policy "role_checks_read" on role_checks for select using (employee_id = auth.uid() or rw_viewer());
revoke insert, update, delete on role_checks from anon, authenticated;
grant select on role_checks to authenticated;

-- ── Seed: duties and checks from the role document ──
insert into role_items (seed_key, role_key, kind, sort, title, proof, reviewer, frequency, due_day)
select v.* from (values
 -- Sr Admin cum Accounts Manager: duties
 ('sr.d01', 'sr_admin', 'duty', 1,  'Supervise the Jr Admin manager and Office assistant: work allocation, daily review and approval of their outputs', null, null, 'daily', null::int),
 ('sr.d02', 'sr_admin', 'duty', 2,  'Final review and approval of quotations, GST invoices, work completion reports and warranty cards before issue', null, null, 'daily', null),
 ('sr.d03', 'sr_admin', 'duty', 3,  'Books of accounts in Tally: sales, purchase, journal, cash and bank entries, with month-end closing', null, null, 'daily', null),
 ('sr.d04', 'sr_admin', 'duty', 4,  'GST compliance: correct 70:30 split on supply-and-install invoices (70% at 5%, 30% at 18%), GSTR-1 and GSTR-3B filing, and input tax credit matching with GSTR-2B', null, null, 'daily', null),
 ('sr.d05', 'sr_admin', 'duty', 5,  'E-way bills for material movement to sites, and e-invoicing once turnover crosses the applicable limit', null, null, 'daily', null),
 ('sr.d06', 'sr_admin', 'duty', 6,  'TDS deduction, deposit, quarterly returns and issue of Form 16/16A', null, null, 'daily', null),
 ('sr.d07', 'sr_admin', 'duty', 7,  'Payroll: salary processing from verified attendance, and PF, ESI and professional tax compliance', null, null, 'daily', null),
 ('sr.d08', 'sr_admin', 'duty', 8,  'Bank reconciliation, cash and petty cash control, and approval of cash request memos and vouchers', null, null, 'daily', null),
 ('sr.d09', 'sr_admin', 'duty', 9,  'Accounts receivable: follow-up of customer dues, bank loan disbursements and balance payments', null, null, 'daily', null),
 ('sr.d10', 'sr_admin', 'duty', 10, 'Accounts payable: verification of supplier bills against purchase orders and deliveries, and vendor payment scheduling', null, null, 'daily', null),
 ('sr.d11', 'sr_admin', 'duty', 11, 'Purchase order approval and supplier rate negotiation in coordination with the Project manager', null, null, 'daily', null),
 ('sr.d12', 'sr_admin', 'duty', 12, 'Project-wise cost and margin tracking (material, labour, transport and liaison expenses for each site)', null, null, 'daily', null),
 ('sr.d13', 'sr_admin', 'duty', 13, 'Cash flow planning and weekly fund position report to management', null, null, 'daily', null),
 ('sr.d14', 'sr_admin', 'duty', 14, 'Monthly MIS report: sales, collections, outstanding dues, subsidy status and project margins', null, null, 'daily', null),
 ('sr.d15', 'sr_admin', 'duty', 15, 'Coordination with the auditor and CA for statutory audit, income tax returns and year-end finalisation of accounts', null, null, 'daily', null),
 ('sr.d16', 'sr_admin', 'duty', 16, 'Company registrations and renewals: GST, PM Surya Ghar vendor registration, MSME (Udyam), trade licence and insurance', null, null, 'daily', null),
 ('sr.d17', 'sr_admin', 'duty', 17, 'Review, approval and record keeping of customer–vendor agreements on the PM Surya Ghar portal and supplier agreements', null, null, 'daily', null),
 ('sr.d18', 'sr_admin', 'duty', 18, 'Monitoring subsidy and loan status across all customers, and escalation of delayed cases to the Electricity Department or bank', null, null, 'daily', null),
 ('sr.d19', 'sr_admin', 'duty', 19, 'HR administration: joining documents, leave approval, welfare disbursement approval and staff records', null, null, 'daily', null),
 ('sr.d20', 'sr_admin', 'duty', 20, 'Statutory compliance calendar maintenance and on-time payment of all statutory dues', null, null, 'daily', null),
 ('sr.d21', 'sr_admin', 'duty', 21, 'Other tasks assigned by management. Reports to: CEO, Super admin and Auditor', null, null, 'daily', null),
 -- Sr Admin: daily checks (from the role document)
 ('sr.c01', 'sr_admin', 'check', 1,  'Cash in hand counted and matched with the cash book; petty cash vouchers approved', 'Cash book and signed vouchers (closing cash ₹ and voucher nos.)', 'super_admin', 'daily', null),
 ('sr.c02', 'sr_admin', 'check', 2,  'Bank balances checked and all bank transactions of the day entered in Tally', 'Bank statement matched with Tally (closing balance)', 'auditor', 'daily', null),
 ('sr.c03', 'sr_admin', 'check', 3,  'All sales, purchase, receipt, payment and journal entries of the day posted in Tally', 'Day book printout (no. of entries)', 'auditor', 'daily', null),
 ('sr.c04', 'sr_admin', 'check', 4,  'GST invoices issued today checked for the 70:30 split, GSTIN and HSN/SAC codes', 'Invoice copies (invoice numbers)', 'auditor', 'daily', null),
 ('sr.c05', 'sr_admin', 'check', 5,  'E-way bills generated for all material sent to sites today', 'E-way bill numbers', 'auditor', 'daily', null),
 ('sr.c06', 'sr_admin', 'check', 6,  'Customer payments received and receipts issued; overdue customers followed up', 'Collection list and receipt numbers', 'ceo', 'daily', null),
 ('sr.c07', 'sr_admin', 'check', 7,  'Supplier payments made only against approved bills and purchase orders', 'Payment list with approvals (PO / bill nos.)', 'ceo', 'daily', null),
 ('sr.c08', 'sr_admin', 'check', 8,  'Fund position: closing cash and bank balance, and payments due in the next 7 days', 'Fund position sheet', 'ceo', 'daily', null),
 ('sr.c09', 'sr_admin', 'check', 9,  'Subsidy and loan status updated for every pending customer; delayed cases escalated', 'Subsidy and loan tracker (cases escalated)', 'ceo', 'daily', null),
 ('sr.c10', 'sr_admin', 'check', 10, 'Work of the Jr Admin manager and Office assistant reviewed (quotations, completion reports, filing, job cards)', 'Task sheet signed off / their checklists reviewed in the portal', 'super_admin', 'daily', null),
 ('sr.c11', 'sr_admin', 'check', 11, 'Staff attendance and leave verified', 'Attendance register / portal attendance', 'super_admin', 'daily', null),
 ('sr.c12', 'sr_admin', 'check', 12, 'Statutory due dates in the next 7 days checked (GST, TDS, PF, ESI)', 'Compliance calendar', 'auditor', 'daily', null),
 ('sr.c13', 'sr_admin', 'check', 13, 'Pending issues, risks and approvals needed from management listed', 'End-of-day report (Daily Report in the portal)', 'ceo_super', 'daily', null),
 -- Sr Admin: weekly and monthly (statutory calendar and reports from the duties)
 ('sr.w01', 'sr_admin', 'check', 20, 'Weekly fund position and cash flow plan for next week sent to management', 'Fund position report', 'ceo', 'weekly', 6),
 ('sr.m01', 'sr_admin', 'check', 30, 'Bank reconciliation for last month completed', 'Bank reconciliation statement', 'auditor', 'monthly', 5),
 ('sr.m02', 'sr_admin', 'check', 31, 'TDS for last month deposited', 'Challan numbers', 'auditor', 'monthly', 7),
 ('sr.m03', 'sr_admin', 'check', 32, 'Salaries for last month processed from verified attendance and paid', 'Payroll sheet and bank transfer reference', 'ceo', 'monthly', 7),
 ('sr.m04', 'sr_admin', 'check', 33, 'Month-end closing in Tally and monthly MIS report (sales, collections, outstanding dues, subsidy status, project margins)', 'MIS report', 'ceo', 'monthly', 10),
 ('sr.m05', 'sr_admin', 'check', 34, 'Project-wise cost and margin updated for every site (material, labour, transport, liaison)', 'Project margin sheet', 'ceo', 'monthly', 10),
 ('sr.m06', 'sr_admin', 'check', 35, 'GSTR-1 filed for last month', 'ARN number', 'auditor', 'monthly', 11),
 ('sr.m07', 'sr_admin', 'check', 36, 'PF and ESI for last month paid', 'Challan numbers', 'auditor', 'monthly', 15),
 ('sr.m08', 'sr_admin', 'check', 37, 'GSTR-3B filed and input tax credit matched with GSTR-2B', 'ARN number and ITC reconciliation', 'auditor', 'monthly', 20),
 ('sr.m09', 'sr_admin', 'check', 38, 'Registrations and renewals checked (GST, PM Surya Ghar vendor, Udyam, trade licence, insurance); anything expiring in 60 days started', 'Renewal list with expiry dates', 'ceo', 'monthly', 25),

 -- Jr Admin Manager: duties
 ('jr.d01', 'jr_admin', 'duty', 1,  'Quotation preparation and revision based on the project manager''s site survey', null, null, 'daily', null),
 ('jr.d02', 'jr_admin', 'duty', 2,  'Work completion report preparation on company letterhead (required for DISCOM inspection)', null, null, 'daily', null),
 ('jr.d03', 'jr_admin', 'duty', 3,  'SLD (single line diagram) preparation from site data shared by the project manager', null, null, 'daily', null),
 ('jr.d04', 'jr_admin', 'duty', 4,  'Warranty card preparation (modules, inverter and workmanship) and handover to customer', null, null, 'daily', null),
 ('jr.d05', 'jr_admin', 'duty', 5,  'O&M scheduling, service complaint logging and follow-up', null, null, 'daily', null),
 ('jr.d06', 'jr_admin', 'duty', 6,  'Solar application on the PM Surya Ghar national portal and technical feasibility follow-up with the Electricity Department', null, null, 'daily', null),
 ('jr.d07', 'jr_admin', 'duty', 7,  'Commissioning document upload and subsidy redemption support until the subsidy is credited to the customer', null, null, 'daily', null),
 ('jr.d08', 'jr_admin', 'duty', 8,  'GST invoice generation and tracking of customer payments due', null, null, 'daily', null),
 ('jr.d09', 'jr_admin', 'duty', 9,  'Solar bank loan file preparation and bank follow-up until disbursement', null, null, 'daily', null),
 ('jr.d10', 'jr_admin', 'duty', 10, 'Vendor agreement processing: customer–vendor agreements on the PM Surya Ghar portal and agreements with suppliers', null, null, 'daily', null),
 ('jr.d11', 'jr_admin', 'duty', 11, 'Customer communication from enquiry to subsidy credit (office-side queries and status updates)', null, null, 'daily', null),
 ('jr.d12', 'jr_admin', 'duty', 12, 'Supplier document collection (DCR certificate, module and inverter datasheets, warranty certificates)', null, null, 'daily', null),
 ('jr.d13', 'jr_admin', 'duty', 13, 'Other tasks assigned by management. Reports to: Sr Admin cum Accounts manager', null, null, 'daily', null),
 -- Jr Admin: daily checks
 ('jr.c01', 'jr_admin', 'check', 1,  'Quotations prepared or revised today from the project manager''s site surveys', 'Quotation numbers', 'sr_admin', 'daily', null),
 ('jr.c02', 'jr_admin', 'check', 2,  'Work completion reports and SLDs prepared for sites ready for DISCOM inspection', 'Job card numbers of reports / SLDs prepared', 'project_manager', 'daily', null),
 ('jr.c03', 'jr_admin', 'check', 3,  'Warranty cards (modules, inverter, workmanship) prepared and handed over for commissioned sites', 'Job card numbers', 'sr_admin', 'daily', null),
 ('jr.c04', 'jr_admin', 'check', 4,  'Service complaints logged today and every open complaint followed up', 'Service ticket numbers', 'sr_admin', 'daily', null),
 ('jr.c05', 'jr_admin', 'check', 5,  'PM Surya Ghar: new applications filed and technical feasibility followed up with the Electricity Department', 'Application / consumer numbers', 'sr_admin', 'daily', null),
 ('jr.c06', 'jr_admin', 'check', 6,  'Commissioning documents uploaded and subsidy redemption followed up for every pending customer', 'Subsidy tracker updated (customers)', 'sr_admin', 'daily', null),
 ('jr.c07', 'jr_admin', 'check', 7,  'GST invoices generated today and the customer payments-due list updated', 'Invoice numbers', 'sr_admin', 'daily', null),
 ('jr.c08', 'jr_admin', 'check', 8,  'Bank loan files prepared and banks followed up until disbursement', 'Customer and bank status', 'sr_admin', 'daily', null),
 ('jr.c09', 'jr_admin', 'check', 9,  'Vendor agreements processed: customer–vendor agreements on the PM Surya Ghar portal and supplier agreements', 'Agreement references', 'sr_admin', 'daily', null),
 ('jr.c10', 'jr_admin', 'check', 10, 'Customer queries answered and status updates sent (enquiry to subsidy credit)', 'Call / WhatsApp log', 'sr_admin', 'daily', null),
 ('jr.c11', 'jr_admin', 'check', 11, 'Supplier documents collected for material received (DCR certificate, datasheets, warranty certificates)', 'Documents filed (supplier / invoice)', 'sr_admin', 'daily', null),
 ('jr.c12', 'jr_admin', 'check', 12, 'Pending issues and approvals needed listed for the Sr Admin', 'End-of-day report (Daily Report in the portal)', 'sr_admin', 'daily', null),
 ('jr.w01', 'jr_admin', 'check', 20, 'O&M visits for next week scheduled and customers informed', 'O&M schedule', 'sr_admin', 'weekly', 6),

 -- Project Manager: duties
 ('pm.d01', 'project_manager', 'duty', 1,  'Project planning and site-wise schedule (survey to commissioning)', null, null, 'daily', null),
 ('pm.d02', 'project_manager', 'duty', 2,  'Material requirement scheduling and site material verification against BOM', null, null, 'daily', null),
 ('pm.d03', 'project_manager', 'duty', 3,  'Project team work allocation and daily progress review', null, null, 'daily', null),
 ('pm.d04', 'project_manager', 'duty', 4,  'Site survey (shadow-free area, roof structure, sanctioned load and earthing) and data for the site feasibility report', null, null, 'daily', null),
 ('pm.d05', 'project_manager', 'duty', 5,  'Site-side customer coordination (installation scheduling, site readiness and handover)', null, null, 'daily', null),
 ('pm.d06', 'project_manager', 'duty', 6,  'EB liaison for each site: feasibility, joint inspection (JIR) and net meter installation', null, null, 'daily', null),
 ('pm.d07', 'project_manager', 'duty', 7,  'Job card data transfer to office assistant', null, null, 'daily', null),
 ('pm.d08', 'project_manager', 'duty', 8,  'EB document submission (work completion report, DCR certificate and net metering application)', null, null, 'daily', null),
 ('pm.d09', 'project_manager', 'duty', 9,  'Physical submission of loan documents at the bank when required (file prepared by Admin manager)', null, null, 'daily', null),
 ('pm.d10', 'project_manager', 'duty', 10, 'Project data transfer to the Admin manager: panel and inverter serial numbers, panel and inverter specs, cable specs and lengths, ACDB/DCDB specs and string connections', null, null, 'daily', null),
 ('pm.d11', 'project_manager', 'duty', 11, 'Completion report checking and approval', null, null, 'daily', null),
 ('pm.d12', 'project_manager', 'duty', 12, 'SLD checking and approval', null, null, 'daily', null),
 ('pm.d13', 'project_manager', 'duty', 13, 'Quality, earthing and safety checks at site (PPE and working at height)', null, null, 'daily', null),
 ('pm.d14', 'project_manager', 'duty', 14, 'Testing, commissioning and customer handover with operation briefing', null, null, 'daily', null),
 ('pm.d15', 'project_manager', 'duty', 15, 'Customer invoice and other document submission', null, null, 'daily', null),
 ('pm.d16', 'project_manager', 'duty', 16, 'Payment collection and submission to Admin manager office', null, null, 'daily', null),
 -- Project Manager: daily checks
 ('pm.c01', 'project_manager', 'check', 1,  'Team work for today allocated and progress reviewed at every active site; tomorrow''s plan set', 'Day plan / tasks in the portal', 'ceo', 'daily', null),
 ('pm.c02', 'project_manager', 'check', 2,  'Material at each active site verified against the BOM; shortages raised', 'Material check per job card', 'sr_admin', 'daily', null),
 ('pm.c03', 'project_manager', 'check', 3,  'Site surveys done today with shadow-free area, roof structure, sanctioned load and earthing recorded', 'Survey sheets / photos (customers)', 'ceo', 'daily', null),
 ('pm.c04', 'project_manager', 'check', 4,  'Customers coordinated: installation dates confirmed, site readiness checked', 'Call log (customers)', 'ceo', 'daily', null),
 ('pm.c05', 'project_manager', 'check', 5,  'EB liaison updated for every site: feasibility, JIR and net meter status', 'EB status per job card', 'ceo', 'daily', null),
 ('pm.c06', 'project_manager', 'check', 6,  'EB documents submitted (work completion report, DCR certificate, net metering application)', 'Submission acknowledgements', 'sr_admin', 'daily', null),
 ('pm.c07', 'project_manager', 'check', 7,  'Job card data handed to the Office assistant', 'Job card numbers', 'sr_admin', 'daily', null),
 ('pm.c08', 'project_manager', 'check', 8,  'Project data sent to the Admin manager for completed sites (serial numbers, specs, cables, ACDB/DCDB, strings)', 'Data sheet per job card', 'sr_admin', 'daily', null),
 ('pm.c09', 'project_manager', 'check', 9,  'Completion reports and SLDs from the Jr Admin checked and approved', 'Approved job card numbers', 'sr_admin', 'daily', null),
 ('pm.c10', 'project_manager', 'check', 10, 'Quality, earthing and safety (PPE, working at height) checked at every active site', 'Site photos', 'ceo', 'daily', null),
 ('pm.c11', 'project_manager', 'check', 11, 'Testing, commissioning and handover with operation briefing done where due', 'Handover sheet signed by customer', 'ceo', 'daily', null),
 ('pm.c12', 'project_manager', 'check', 12, 'Loan documents submitted at the bank where required', 'Bank acknowledgement', 'sr_admin', 'daily', null),
 ('pm.c13', 'project_manager', 'check', 13, 'Customer payments and documents collected and handed to the Admin office', 'Receipt numbers', 'sr_admin', 'daily', null),
 ('pm.c14', 'project_manager', 'check', 14, 'Pending issues, risks and help needed reported', 'End-of-day report (Daily Report in the portal)', 'ceo', 'daily', null),

 -- Office Assistant: duties
 ('oa.d01', 'office_assistant', 'duty', 1,  'Document filing (customer-wise project files: application, feasibility, agreement, completion report, warranty and subsidy documents)', null, null, 'daily', null),
 ('oa.d02', 'office_assistant', 'duty', 2,  'Cash request memo writing and processing', null, null, 'daily', null),
 ('oa.d03', 'office_assistant', 'duty', 3,  'Inward and outward dispatch register maintenance', null, null, 'daily', null),
 ('oa.d04', 'office_assistant', 'duty', 4,  'File printing and document scanning requested by the admin managers and project manager', null, null, 'daily', null),
 ('oa.d05', 'office_assistant', 'duty', 5,  'Manual attendance entry and weekly cross-checking', null, null, 'daily', null),
 ('oa.d06', 'office_assistant', 'duty', 6,  'Leave application and document maintenance', null, null, 'daily', null),
 ('oa.d07', 'office_assistant', 'duty', 7,  'Job card entry and maintenance', null, null, 'daily', null),
 ('oa.d08', 'office_assistant', 'duty', 8,  'Cash voucher entry and bank entry', null, null, 'daily', null),
 ('oa.d09', 'office_assistant', 'duty', 9,  'Payment receipt generation', null, null, 'daily', null),
 ('oa.d10', 'office_assistant', 'duty', 10, 'Welfare disbursement document preparation', null, null, 'daily', null),
 -- Office Assistant: daily and weekly checks
 ('oa.c01', 'office_assistant', 'check', 1,  'Documents received today filed in the customer-wise project files', 'File register (customers)', 'sr_admin', 'daily', null),
 ('oa.c02', 'office_assistant', 'check', 2,  'Cash request memos written and processed', 'Memo numbers', 'sr_admin', 'daily', null),
 ('oa.c03', 'office_assistant', 'check', 3,  'Inward and outward dispatch register updated', 'Register entry numbers', 'sr_admin', 'daily', null),
 ('oa.c04', 'office_assistant', 'check', 4,  'Printing and scanning requests from the admin managers and project manager completed', 'Request list', 'sr_admin', 'daily', null),
 ('oa.c05', 'office_assistant', 'check', 5,  'Manual attendance entered for today', 'Attendance register', 'sr_admin', 'daily', null),
 ('oa.c06', 'office_assistant', 'check', 6,  'Leave applications and documents filed', 'Leave file', 'sr_admin', 'daily', null),
 ('oa.c07', 'office_assistant', 'check', 7,  'Job cards entered or updated from the project manager''s data', 'Job card numbers', 'project_manager', 'daily', null),
 ('oa.c08', 'office_assistant', 'check', 8,  'Cash vouchers and bank entries posted', 'Voucher numbers', 'sr_admin', 'daily', null),
 ('oa.c09', 'office_assistant', 'check', 9,  'Payment receipts generated for every payment received', 'Receipt numbers', 'sr_admin', 'daily', null),
 ('oa.c10', 'office_assistant', 'check', 10, 'Pending work listed for tomorrow', 'End-of-day report (Daily Report in the portal)', 'sr_admin', 'daily', null),
 ('oa.w01', 'office_assistant', 'check', 20, 'Week''s manual attendance cross-checked with the portal', 'Attendance register signed', 'sr_admin', 'weekly', 6),
 ('oa.w02', 'office_assistant', 'check', 21, 'Welfare disbursement documents prepared for the week', 'Welfare sheet (from the attendance report)', 'sr_admin', 'weekly', 6)
) as v(seed_key, role_key, kind, sort, title, proof, reviewer, frequency, due_day)
on conflict (seed_key) do nothing;

-- ── My role: duties, checks and my entries for a day ──
create or replace function my_role_work(p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  r text := work_role(auth.uid());
  d date := coalesce(p_date, ist_today());
begin
  if r is null then return jsonb_build_object('work_role', null); end if;
  return jsonb_build_object('work_role', r, 'date', d, 'today', ist_today(),
    'duties', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title) order by i.sort, i.title), '[]'::jsonb)
                 from role_items i where i.role_key = r and i.kind = 'duty' and i.active),
    'checks', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'title', i.title, 'proof', i.proof, 'reviewer', i.reviewer,
                   'frequency', i.frequency, 'due_day', i.due_day, 'period', rw_period(i.frequency, d), 'due_date', rw_due(i.frequency, i.due_day, d),
                   'entry', (select to_jsonb(c) from role_checks c where c.employee_id = auth.uid() and c.item_id = i.id
                               and c.period_start = rw_period(i.frequency, d)))
                 order by case i.frequency when 'daily' then 0 when 'weekly' then 1 else 2 end, i.sort, i.title), '[]'::jsonb)
                 from role_items i where i.role_key = r and i.kind = 'check' and i.active));
end $$;

-- ── Save my checklist for today or yesterday: [{item_id, status: done|na|not_done, proof, note}] ──
create or replace function save_role_checks(p_date date, p_items jsonb)
returns int language plpgsql security definer set search_path = public as $$
declare
  r   text := work_role(auth.uid());
  x   jsonb;
  it  role_items%rowtype;
  ex  role_checks%rowtype;
  per date;
  st  text; pf text; nt text;
  n   int := 0;
begin
  if r is null then raise exception 'No role checklist is set for you. Ask the CEO.'; end if;
  if p_date is null or p_date > ist_today() or p_date < ist_today() - 1 then
    raise exception 'You can fill the checklist for today or yesterday only.';
  end if;
  for x in select * from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) loop
    st := nullif(trim(coalesce(x ->> 'status', '')), '');
    if st is null then continue; end if;
    select * into it from role_items where id = (x ->> 'item_id')::uuid and active and kind = 'check';
    if not found or it.role_key <> r then raise exception 'That checklist item is not part of your role.'; end if;
    if st not in ('done', 'na', 'not_done') then raise exception 'Unknown status %.', st; end if;
    pf := nullif(trim(coalesce(x ->> 'proof', '')), '');
    nt := nullif(trim(coalesce(x ->> 'note', '')), '');
    if st = 'done' and length(coalesce(pf, '')) < 2 then
      raise exception 'Write the proof for "%" (%).', it.title, coalesce(it.proof, 'reference numbers');
    end if;
    if st = 'not_done' and length(coalesce(nt, '')) < 5 then
      raise exception 'Give the reason "%" was not done.', it.title;
    end if;
    per := rw_period(it.frequency, p_date);
    select * into ex from role_checks where employee_id = auth.uid() and item_id = it.id and period_start = per;
    if found then
      if ex.status = st and ex.proof is not distinct from pf and ex.note is not distinct from nt then continue; end if;
      if ex.review_status = 'ok' then raise exception '"%" is already reviewed OK and cannot be changed.', it.title; end if;
    end if;
    insert into role_checks (employee_id, item_id, period_start, done_on, status, proof, note, late)
    values (auth.uid(), it.id, per, p_date, st, pf, nt, now() > ((p_date + time '20:00') at time zone 'Asia/Kolkata'))
    on conflict (employee_id, item_id, period_start) do update
      set done_on = excluded.done_on, status = excluded.status, proof = excluded.proof, note = excluded.note,
          late = excluded.late, updated_at = now(), review_status = null, review_note = null, reviewed_by = null, reviewed_at = null;
    n := n + 1;
  end loop;
  return n;
end $$;

-- ── Review an entry: 'ok' or 'redo' (with a reason) ──
create or replace function review_role_check(p_id uuid, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare c role_checks%rowtype; it role_items%rowtype;
begin
  select * into c from role_checks where id = p_id for update;
  if not found then raise exception 'Checklist entry not found.'; end if;
  select * into it from role_items where id = c.item_id;
  if c.employee_id = auth.uid() then raise exception 'You cannot review your own checklist.'; end if;
  if not rw_can_review(it.reviewer) then raise exception 'This item is reviewed by someone else.'; end if;
  if p_status not in ('ok', 'redo') then raise exception 'Choose OK or Send back.'; end if;
  if p_status = 'redo' and length(trim(coalesce(p_note, ''))) < 5 then raise exception 'Write what needs to be corrected.'; end if;
  update role_checks set review_status = p_status, review_note = nullif(trim(coalesce(p_note, '')), ''),
         reviewed_by = auth.uid(), reviewed_at = now() where id = p_id;
  if p_status = 'redo' then
    insert into notifications (user_id, type, title, message, link)
    values (c.employee_id, 'role_check', 'Checklist item sent back', it.title || ': ' || trim(p_note), '/staff/role-work');
  end if;
end $$;

-- ── Entries waiting for my review (last 31 days) ──
create or replace function role_review_queue()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'employee_id', c.employee_id, 'name', pr.full_name, 'designation', pr.designation,
           'title', i.title, 'proof_hint', i.proof, 'reviewer', i.reviewer, 'frequency', i.frequency, 'done_on', c.done_on,
           'status', c.status, 'proof', c.proof, 'note', c.note, 'late', c.late, 'submitted_at', c.submitted_at)
         order by c.done_on desc, pr.full_name, i.sort), '[]'::jsonb)
    from role_checks c join role_items i on i.id = c.item_id join profiles pr on pr.id = c.employee_id
   where c.review_status is null and c.employee_id <> auth.uid() and c.done_on >= ist_today() - 31 and rw_can_review(i.reviewer)
$$;

-- ── Tracker: every person's checklist for one day ──
create or replace function role_tracker(p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_start date := coalesce((select (data ->> 'start_date')::date from business_settings where key = 'role_work'), ist_today());
begin
  if not rw_viewer() then raise exception 'Only the CEO and the reviewers can see everyone''s checklists.'; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('employee_id', p.id, 'name', p.full_name, 'designation', p.designation, 'work_role', p.wr,
             'on_leave', exists (select 1 from leaves l where l.employee_id = p.id and l.status = 'approved' and l.type <> 'permission'
                           and coalesce(l.duration, 'full') <> 'half' and p_date between l.from_date and coalesce(l.to_date, l.from_date)),
             'sunday', extract(dow from p_date) = 0, 'before_start', p_date < v_start,
             'items', (select coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'title', i.title, 'proof_hint', i.proof, 'reviewer', i.reviewer,
                          'frequency', i.frequency, 'due_date', rw_due(i.frequency, i.due_day, p_date),
                          'entry', (select jsonb_build_object('id', c.id, 'status', c.status, 'proof', c.proof, 'note', c.note, 'done_on', c.done_on,
                                      'late', c.late, 'submitted_at', c.submitted_at, 'review_status', c.review_status, 'review_note', c.review_note)
                                      from role_checks c where c.employee_id = p.id and c.item_id = i.id
                                       and c.period_start = rw_period(i.frequency, p_date)))
                        order by case i.frequency when 'daily' then 0 when 'weekly' then 1 else 2 end, i.sort), '[]'::jsonb)
                        from role_items i where i.role_key = p.wr and i.kind = 'check' and i.active))
           order by p.wr, p.full_name), '[]'::jsonb)
      from (select pr.id, pr.full_name, pr.designation, work_role(pr.id) as wr from profiles pr where pr.status = 'active') p
     where p.wr is not null);
end $$;

-- ── Tracker: a month per person (daily completion each day, and weekly / monthly items due in the month) ──
create or replace function role_tracker_month(p_month date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_start date := coalesce((select (data ->> 'start_date')::date from business_settings where key = 'role_work'), ist_today());
  m0 date := date_trunc('month', p_month)::date;
  m1 date := (date_trunc('month', p_month) + interval '1 month - 1 day')::date;
begin
  if not rw_viewer() then raise exception 'Only the CEO and the reviewers can see everyone''s checklists.'; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('employee_id', p.id, 'name', p.full_name, 'designation', p.designation, 'work_role', p.wr,
      'daily_items', (select count(*) from role_items i where i.role_key = p.wr and i.kind = 'check' and i.active and i.frequency = 'daily'),
      'days', (select jsonb_agg(jsonb_build_object('day', g::date,
                 'state', case when g::date > ist_today() then 'future' when g::date < p.d0 then 'before' when extract(dow from g) = 0 then 'off'
                               when exists (select 1 from leaves l where l.employee_id = p.id and l.status = 'approved' and l.type <> 'permission'
                                              and coalesce(l.duration, 'full') <> 'half' and g::date between l.from_date and coalesce(l.to_date, l.from_date)) then 'leave'
                               else 'work' end,
                 'done',     (select count(*) from role_checks c join role_items i on i.id = c.item_id
                               where c.employee_id = p.id and i.frequency = 'daily' and i.active and c.period_start = g::date and c.status in ('done', 'na')),
                 'not_done', (select count(*) from role_checks c join role_items i on i.id = c.item_id
                               where c.employee_id = p.id and i.frequency = 'daily' and i.active and c.period_start = g::date and c.status = 'not_done'),
                 'ok',       (select count(*) from role_checks c join role_items i on i.id = c.item_id
                               where c.employee_id = p.id and i.frequency = 'daily' and i.active and c.period_start = g::date and c.review_status = 'ok'))
               order by g) from generate_series(m0, m1, interval '1 day') g),
      'periodic', (select coalesce(jsonb_agg(jsonb_build_object('title', i.title, 'frequency', i.frequency, 'period', per.ps,
                      'due_date', rw_due(i.frequency, i.due_day, per.ps), 'status', c.status, 'proof', c.proof, 'review_status', c.review_status)
                    order by rw_due(i.frequency, i.due_day, per.ps), i.sort), '[]'::jsonb)
                   from role_items i
                   cross join lateral (select distinct rw_period(i.frequency, g::date) as ps from generate_series(m0, m1, interval '1 day') g) per
                   left join role_checks c on c.employee_id = p.id and c.item_id = i.id and c.period_start = per.ps
                  where i.role_key = p.wr and i.kind = 'check' and i.active and i.frequency <> 'daily'
                    and rw_due(i.frequency, i.due_day, per.ps) between greatest(m0, p.d0) and m1))
      order by p.wr, p.full_name), '[]'::jsonb)
      from (select pr.id, pr.full_name, pr.designation, work_role(pr.id) as wr,
                   greatest(m0, v_start, coalesce(pr.created_at::date, m0)) as d0
              from profiles pr where pr.status = 'active') p
     where p.wr is not null);
end $$;

-- ── CEO: who follows which role ('auto', 'none' or a role) ──
create or replace function set_work_role(p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  if not is_admin() then raise exception 'Only the CEO can set roles.'; end if;
  if p_role not in ('auto', 'none', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant') then raise exception 'Unknown role.'; end if;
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

-- ── CEO: people and their roles ──
create or replace function role_people()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare ov jsonb := coalesce((select data -> 'people' from business_settings where key = 'role_work'), '{}'::jsonb);
begin
  if not is_admin() then raise exception 'Only the CEO can set roles.'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', pr.id, 'name', pr.full_name, 'designation', pr.designation, 'role', pr.role,
                    'auto', work_role_auto(pr.role, pr.allocation_level, pr.designation), 'override', ov ->> pr.id::text,
                    'work_role', work_role(pr.id)) order by pr.full_name), '[]'::jsonb)
            from profiles pr where pr.status = 'active' and pr.role <> 'admin');
end $$;

-- ── CEO: add or change an item (p_id null = new). Switch off instead of deleting, so history stays. ──
create or replace function save_role_item(p_id uuid, p_role text, p_kind text, p_title text, p_proof text, p_reviewer text,
                                          p_frequency text, p_due_day int, p_sort int, p_active boolean)
returns uuid language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if not is_admin() then raise exception 'Only the CEO can change the role checklists.'; end if;
  if length(trim(coalesce(p_title, ''))) < 5 then raise exception 'Write the item (at least 5 letters).'; end if;
  if p_kind = 'check' and p_reviewer is null then raise exception 'Choose who reviews this check.'; end if;
  if coalesce(p_frequency, 'daily') = 'weekly' and (p_due_day is null or p_due_day not between 1 and 7) then raise exception 'Choose the weekday it is due.'; end if;
  if coalesce(p_frequency, 'daily') = 'monthly' and (p_due_day is null or p_due_day not between 1 and 31) then raise exception 'Choose the date of the month it is due.'; end if;
  if p_id is null then
    insert into role_items (role_key, kind, sort, title, proof, reviewer, frequency, due_day, active)
    values (p_role, p_kind, coalesce(p_sort, 50), trim(p_title), nullif(trim(coalesce(p_proof, '')), ''),
            case when p_kind = 'check' then p_reviewer end, coalesce(p_frequency, 'daily'),
            case when coalesce(p_frequency, 'daily') = 'daily' then null else p_due_day end, coalesce(p_active, true))
    returning id into v;
  else
    update role_items set role_key = p_role, kind = p_kind, sort = coalesce(p_sort, sort), title = trim(p_title),
           proof = nullif(trim(coalesce(p_proof, '')), ''), reviewer = case when p_kind = 'check' then p_reviewer end,
           frequency = coalesce(p_frequency, 'daily'), due_day = case when coalesce(p_frequency, 'daily') = 'daily' then null else p_due_day end,
           active = coalesce(p_active, true), updated_at = now()
     where id = p_id returning id into v;
    if v is null then raise exception 'Item not found.'; end if;
  end if;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
  values (auth.uid(), 'role_item', 'role_items', v, p_role || ' · ' || p_kind || ' · ' || trim(p_title) || case when coalesce(p_active, true) then '' else ' (switched off)' end);
  return v;
end $$;

revoke all on function my_role_work(date), save_role_checks(date, jsonb), review_role_check(uuid, text, text), role_review_queue(),
  role_tracker(date), role_tracker_month(date), set_work_role(uuid, text), role_people(),
  save_role_item(uuid, text, text, text, text, text, text, int, int, boolean) from public, anon;
grant execute on function my_role_work(date), save_role_checks(date, jsonb), review_role_check(uuid, text, text), role_review_queue(),
  role_tracker(date), role_tracker_month(date), set_work_role(uuid, text), role_people(),
  save_role_item(uuid, text, text, text, text, text, text, int, int, boolean) to authenticated;

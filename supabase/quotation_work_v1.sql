-- ═══════════════════════════════════════════════════════════════
-- quotation_work_v1.sql
-- Quotation work in Tasks (3 Dec 2026): who gave each part of an enquiry, and when.
--   · Site visit (assigned_engineer_id), preparing the quotation (assigned_sales_id) and the customer
--     follow-up (follow_up_manager_id) now record who gave the work and when (…_given_by / …_given_at),
--     so Tasks (list and Flow) can show "given by → given to" for quotation work too.
--   · Earlier allocations are filled in from the "… given to you · by NAME" notifications.
-- Needs quotation_allocation_v1.sql. Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table quotation_requests add column if not exists engineer_given_by  uuid references profiles(id) on delete set null;
alter table quotation_requests add column if not exists engineer_given_at  timestamptz;
alter table quotation_requests add column if not exists sales_given_by     uuid references profiles(id) on delete set null;
alter table quotation_requests add column if not exists sales_given_at     timestamptz;
alter table quotation_requests add column if not exists follow_up_given_by uuid references profiles(id) on delete set null;
alter table quotation_requests add column if not exists follow_up_given_at timestamptz;

-- Set by the database only: whoever changes the person is recorded
create or replace function quotation_work_given()
returns trigger language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); ins boolean := tg_op = 'INSERT';
begin
  if current_setting('gss.work_backfill', true) = '1' then return new; end if;   -- the fill-in below
  if ins or new.assigned_engineer_id is distinct from old.assigned_engineer_id then
    new.engineer_given_by := case when new.assigned_engineer_id is null then null else me end;
    new.engineer_given_at := case when new.assigned_engineer_id is null then null else now() end;
  else
    new.engineer_given_by := old.engineer_given_by; new.engineer_given_at := old.engineer_given_at;
  end if;
  if ins or new.assigned_sales_id is distinct from old.assigned_sales_id then
    new.sales_given_by := case when new.assigned_sales_id is null then null else me end;
    new.sales_given_at := case when new.assigned_sales_id is null then null else now() end;
  else
    new.sales_given_by := old.sales_given_by; new.sales_given_at := old.sales_given_at;
  end if;
  if ins or new.follow_up_manager_id is distinct from old.follow_up_manager_id then
    new.follow_up_given_by := case when new.follow_up_manager_id is null then null else me end;
    new.follow_up_given_at := case when new.follow_up_manager_id is null then null else now() end;
  else
    new.follow_up_given_by := old.follow_up_given_by; new.follow_up_given_at := old.follow_up_given_at;
  end if;
  return new;
end;$$;
drop trigger if exists trg_quotation_work_given on quotation_requests;
create trigger trg_quotation_work_given before insert or update on quotation_requests
  for each row execute function quotation_work_given();

-- Fill in earlier allocations from the notifications the assignees received ("… · by NAME")
do $$
declare r record;
begin
  perform set_config('gss.work_backfill', '1', true);
  for r in
    -- the latest "given to you" notification for that person and quotation: its date, and the name after "· by"
    select q.id, x.col, x.uid, n.given, n.giver
      from quotation_requests q
      cross join lateral (values
        ('engineer',  q.assigned_engineer_id, 'Site visit given to you',         q.engineer_given_at),
        ('sales',     q.assigned_sales_id,    'Quotation to prepare',            q.sales_given_at),
        ('follow_up', q.follow_up_manager_id, 'Customer follow-up given to you', q.follow_up_given_at)) as x(col, uid, title, done)
      left join lateral (
        select m.created_at as given,
               (select p.id from profiles p where p.full_name = substring(m.message from ' · by (.+)$') order by p.status = 'active' desc limit 1) as giver
          from notifications m
         where m.user_id = x.uid and m.title = x.title and m.link = '/staff/quotations/' || q.id
         order by m.created_at desc limit 1) n on true
     where x.uid is not null and x.done is null
  loop
    execute format('update quotation_requests set %I = $1, %I = $2 where id = $3',
                   r.col || '_given_by', r.col || '_given_at')
      using r.giver, coalesce(r.given, (select created_at from quotation_requests where id = r.id)), r.id;
  end loop;
  perform set_config('gss.work_backfill', '0', true);
end $$;

-- Payment receipts (19 Dec 2026)
-- Every amount recorded against a project's payment schedule (advance, before delivery, final …) already goes into
-- payment_receipts (growth_v1.sql). Now each one is a numbered receipt the customer can be given:
--   · receipt_number GSS/RCT/<FY>/0001, numbered in the financial year of the date the money was received.
--     Existing rows are numbered once, oldest first.
--   · record_payment() also returns the new receipt's id and number, so the screen can open it.
--   · cancel_payment_receipt(): CEO only, with a reason. The receipt stays (marked CANCELLED, number not reused)
--     and its amount is taken off the payment, so the balance is right again.
-- Needs growth_v1.sql and super_admin_v1.sql (is_ceo). Safe to run more than once.

alter table payment_receipts add column if not exists receipt_number text;
alter table payment_receipts add column if not exists cancelled_at   timestamptz;
alter table payment_receipts add column if not exists cancelled_by   uuid references profiles(id) on delete set null;
alter table payment_receipts add column if not exists cancel_reason  text;
create unique index if not exists payment_receipts_number on payment_receipts (receipt_number) where receipt_number is not null;

-- Next number in the financial year of p_day
create or replace function next_receipt_number(p_day date)
returns text language plpgsql security definer set search_path = public as $$
declare v_fy text := fy_label(coalesce(p_day, (now() at time zone 'Asia/Kolkata')::date)); n integer;
begin
  insert into doc_counters (prefix, fy, last) values ('RCT', v_fy, 1)
  on conflict (prefix, fy) do update set last = doc_counters.last + 1
  returning last into n;
  return 'GSS/RCT/' || v_fy || '/' || lpad(n::text, 4, '0');
end;$$;
revoke all on function next_receipt_number(date) from public, anon, authenticated;

create or replace function payment_receipt_number()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.receipt_number is null then new.receipt_number := next_receipt_number(new.received_on); end if;
  return new;
end;$$;
drop trigger if exists payment_receipt_number on payment_receipts;
create trigger payment_receipt_number before insert on payment_receipts
  for each row execute function payment_receipt_number();

-- Number the receipts recorded before this update, oldest first
do $$ declare r record; begin
  for r in select id, received_on from payment_receipts where receipt_number is null order by received_on, created_at loop
    update payment_receipts set receipt_number = next_receipt_number(r.received_on) where id = r.id;
  end loop;
end $$;

-- Receipts can only be added by record_payment() and cancelled by cancel_payment_receipt()
revoke insert, update, delete on payment_receipts from anon, authenticated;

create or replace function record_payment(p_payment uuid, p_amount numeric, p_mode text, p_ref text, p_date date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare pay project_payments%rowtype; got numeric; left_due numeric; rid uuid; rno text;
begin
  if not is_manager() then raise exception 'Only the CEO or admin manager records payments.'; end if;
  select * into pay from project_payments where id = p_payment for update;
  if not found then raise exception 'Payment not found.'; end if;
  if pay.status in ('paid', 'waived') then raise exception 'This payment is already closed.'; end if;
  if coalesce(p_amount, 0) <= 0 then raise exception 'Enter the amount received.'; end if;
  if p_date is null or p_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'Choose the date the money was received (not in the future).'; end if;
  left_due := pay.amount - coalesce(pay.amount_received, 0);
  if p_amount > left_due + 1 then raise exception 'That is more than the ₹% still due on this payment.', round(left_due); end if;
  got := coalesce(pay.amount_received, 0) + p_amount;
  insert into payment_receipts (payment_id, project_id, amount, mode, reference, received_on, recorded_by, recorded_by_name)
    values (pay.id, pay.project_id, p_amount, nullif(p_mode, ''), nullif(left(p_ref, 120), ''), p_date, auth.uid(), my_name())
    returning id, receipt_number into rid, rno;
  update project_payments set amount_received = got,
         status = case when got >= amount - 1 then 'paid' else 'partial' end,
         paid_date = case when got >= amount - 1 then p_date else paid_date end,
         payment_mode = case when p_mode in ('cash', 'upi', 'neft', 'cheque', 'other') then p_mode else coalesce(payment_mode, 'other') end,
         reference_number = nullif(concat_ws(' · ', nullif(reference_number, ''), nullif(left(p_ref, 120), '')), '')
   where id = pay.id;
  -- Everything paid → the "Final payment received" milestone is done
  if not exists (select 1 from project_payments where project_id = pay.project_id and status not in ('paid', 'waived')) then
    update project_stage_history set status = 'completed', actual_date = coalesce(actual_date, p_date)
     where project_id = pay.project_id and stage_code = 'final_payment' and status not in ('completed', 'skipped');
  end if;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'payment_recorded', 'project_payments', pay.id,
            '₹' || round(p_amount) || ' received for "' || pay.milestone_name || '" · receipt ' || coalesce(rno, '—'));
  return jsonb_build_object('received', got, 'due', greatest(pay.amount - got, 0), 'receipt_id', rid, 'receipt_number', rno);
end;$$;
revoke all on function record_payment(uuid, numeric, text, text, date) from public, anon;
grant execute on function record_payment(uuid, numeric, text, text, date) to authenticated;

create or replace function cancel_payment_receipt(p_receipt uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r payment_receipts%rowtype; pay project_payments%rowtype; got numeric;
begin
  if not is_ceo() then raise exception 'Only the CEO can cancel a receipt.'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why the receipt is being cancelled.'; end if;
  select * into r from payment_receipts where id = p_receipt for update;
  if not found then raise exception 'Receipt not found.'; end if;
  if r.cancelled_at is not null then raise exception 'This receipt is already cancelled.'; end if;
  select * into pay from project_payments where id = r.payment_id for update;
  got := greatest(coalesce(pay.amount_received, 0) - r.amount, 0);
  update payment_receipts set cancelled_at = now(), cancelled_by = auth.uid(), cancel_reason = left(btrim(p_reason), 300)
   where id = r.id;
  update project_payments set amount_received = got,
         status = case when got >= amount - 1 then 'paid' when got > 0 then 'partial' else 'pending' end,
         paid_date = case when got >= amount - 1 then paid_date else null end
   where id = pay.id;
  insert into audit_log (action_by, action_type, target_entity, target_id, description)
    values (auth.uid(), 'receipt_cancelled', 'payment_receipts', r.id,
            'Receipt ' || coalesce(r.receipt_number, '—') || ' (₹' || round(r.amount) || ') cancelled: ' || left(btrim(p_reason), 300));
  return jsonb_build_object('received', got, 'due', greatest(pay.amount - got, 0));
end;$$;
revoke all on function cancel_payment_receipt(uuid, text) from public, anon;
grant execute on function cancel_payment_receipt(uuid, text) to authenticated;

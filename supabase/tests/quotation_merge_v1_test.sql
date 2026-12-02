-- Duplicate enquiries / quotations: find, merge, "not duplicates".
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.fails(stmt text, what text, msg text default null) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then
    if msg is not null and sqlerrm not ilike '%' || msg || '%' then raise exception 'FAILED (wrong message "%"): %', sqlerrm, what; end if;
    return;
  end;
  raise exception 'FAILED (should have been refused): %', what;
end $$;
create or replace function pg_temp.act(u text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- m01 CEO · m02 delegate ("Quotations: edit & delete") · m03 staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000e9e01', 'mg-ceo@gss.test',   now(), '{"full_name":"MG CEO"}'),
 ('00000000-0000-0000-0000-0000000e9e02', 'mg-del@gss.test',   now(), '{"full_name":"MG Delegate"}'),
 ('00000000-0000-0000-0000-0000000e9e03', 'mg-staff@gss.test', now(), '{"full_name":"MG Staff"}');
update profiles set status = 'active' where email like 'mg-%@gss.test';
update profiles set role = 'admin' where email = 'mg-ceo@gss.test';
update profiles set quotation_access = true where email = 'mg-del@gss.test';

-- A (older, drafted, history) · B (same mobile, approved with a priced line, has email) · E (same mobile, job card)
-- C / D: same EB number written differently
insert into quotation_requests (id, customer_name, mobile, city, status, source, notes, created_at, follow_up_count, assigned_sales_id) values
 ('e9000000-0000-0000-0000-0000000000a1', 'Ravi Kumar', '+91 98765 43210', 'Lawspet', 'drafted', 'phone', 'Wants 3 kW', now() - interval '5 days', 1, '00000000-0000-0000-0000-0000000e9e03'),
 ('e9000000-0000-0000-0000-0000000000b1', 'Ravi K',     '9876543210',      null,      'approved', 'website', 'Roof is RCC', now() - interval '2 days', 2, null),
 ('e9000000-0000-0000-0000-0000000000c1', 'Selvi',      '9000011111',      'Villianur', 'new', 'phone', null, now() - interval '3 days', 0, null),
 ('e9000000-0000-0000-0000-0000000000d1', 'Selvi M',    '9000022222',      null,       'new', 'walk_in', null, now() - interval '1 day', 0, null);
update quotation_requests set email = 'ravi@example.com', address = '12 Gandhi St' where id = 'e9000000-0000-0000-0000-0000000000b1';
update quotation_requests set eb_consumer_number = 'PY-123 456' where id = 'e9000000-0000-0000-0000-0000000000c1';
update quotation_requests set eb_consumer_number = 'py123456'   where id = 'e9000000-0000-0000-0000-0000000000d1';
insert into quotation_requests (id, customer_name, mobile, status, source, job_number, created_at) values
 ('e9000000-0000-0000-0000-0000000000e1', 'Ravi Kumar (job)', '098765 43210', 'project_created', 'phone', 'GSS-JC-TEST-1', now() - interval '10 days');
insert into quotation_line_items (quotation_id, description, quantity, unit_price) values ('e9000000-0000-0000-0000-0000000000b1', 'Panels', 6, 15000);
insert into quotation_comments (quotation_id, author_name, content) values ('e9000000-0000-0000-0000-0000000000b1', 'MG Staff', 'Called, will visit Monday');
insert into quotation_follow_ups (quotation_id, notes, created_by_name) values ('e9000000-0000-0000-0000-0000000000b1', 'Customer asked for EMI', 'MG Staff');
insert into quotation_status_history (quotation_id, from_status, to_status, changed_by_name) values ('e9000000-0000-0000-0000-0000000000b1', 'drafted', 'approved', 'MG CEO');

-- Staff cannot see or merge
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e9e03');
select pg_temp.fails($$select * from quotation_duplicates()$$, 'staff lists duplicates', 'Quotations: edit');
select pg_temp.fails($$select merge_quotations('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-0000000000b1')$$, 'staff merges', 'Quotations: edit');
commit;

-- Delegate: the groups
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e9e02');
select pg_temp.ok((select count(*) = 1 from quotation_duplicates() where match_type = 'mobile' and match_value = '9876543210'
  and ids = array['e9000000-0000-0000-0000-0000000000e1', 'e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-0000000000b1']::uuid[]), 'same mobile, any format, oldest first');
select pg_temp.ok((select count(*) = 1 from quotation_duplicates() where match_type = 'eb_number' and match_value = 'PY123456'), 'same EB number written differently');
select pg_temp.fails($$select merge_quotations('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-0000000000e1')$$, 'merge away a job card', 'has a job card');
select pg_temp.fails($$select merge_quotations('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-0000000000a1')$$, 'merge into itself', 'two different');
-- B (approved, priced) into A
select merge_quotations('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-0000000000b1', 'Same customer, logged twice');
commit;

select pg_temp.ok(not exists (select 1 from quotation_requests where id = 'e9000000-0000-0000-0000-0000000000b1'), 'duplicate removed');
select pg_temp.ok(not exists (select 1 from quotation_line_items where quotation_id = 'e9000000-0000-0000-0000-0000000000b1'), 'its line items went with it');
select pg_temp.ok((select email = 'ravi@example.com' and address = '12 Gandhi St' and city = 'Lawspet' and status = 'drafted'
  and follow_up_count = 4 and notes like 'Wants 3 kW%[From %] Roof is RCC' and assigned_sales_id = '00000000-0000-0000-0000-0000000e9e03'
  from quotation_requests where id = 'e9000000-0000-0000-0000-0000000000a1'), 'kept one filled in, own values and stage kept');
select pg_temp.ok((select count(*) = 2 from quotation_comments where quotation_id = 'e9000000-0000-0000-0000-0000000000a1'), 'comment moved + merge note');
select pg_temp.ok(exists (select 1 from quotation_comments where quotation_id = 'e9000000-0000-0000-0000-0000000000a1' and content like 'Merged duplicate % Reason: Same customer%'), 'merge note');
select pg_temp.ok((select count(*) = 1 from quotation_follow_ups where quotation_id = 'e9000000-0000-0000-0000-0000000000a1'), 'follow-up moved');
select pg_temp.ok((select count(*) = 1 from quotation_status_history where quotation_id = 'e9000000-0000-0000-0000-0000000000a1'), 'stage history moved');
select pg_temp.ok((select metadata -> 'duplicate' ->> 'customer_name' = 'Ravi K' and (metadata -> 'moved' ->> 'comments')::int = 1
  from audit_log where action_type = 'quotation_merged' and target_id = 'e9000000-0000-0000-0000-0000000000b1'), 'full copy in the audit log');

-- "Not duplicates" hides the group until someone new joins it
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e9e02');
select quotation_dup_dismiss((select match_key from quotation_duplicates() where match_type = 'eb_number'));
select pg_temp.ok(not exists (select 1 from quotation_duplicates() where match_type = 'eb_number'), 'dismissed group hidden');
commit;
insert into quotation_requests (customer_name, mobile, status, source, eb_consumer_number) values ('Selvi again', '9000033333', 'new', 'phone', 'PY 123456');
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e9e02');
select pg_temp.ok((select cardinality(ids) = 3 from quotation_duplicates() where match_type = 'eb_number'), 'a new entry brings the group back');
commit;

-- CEO merge into the job-card quotation: history moves, the locked quotation is not edited
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000e9e01');
select merge_quotations('e9000000-0000-0000-0000-0000000000e1', 'e9000000-0000-0000-0000-0000000000a1');
commit;
select pg_temp.ok((select count(*) = 3 from quotation_comments where quotation_id = 'e9000000-0000-0000-0000-0000000000e1'), 'history follows to the job card quotation');
select pg_temp.ok((select email is null and status = 'project_created' from quotation_requests where id = 'e9000000-0000-0000-0000-0000000000e1'), 'job card quotation not edited');

select 'ALL QUOTATION MERGE CHECKS PASSED';

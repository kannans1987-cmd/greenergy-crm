-- Website chats: who can read them, nobody can change them, only "reviewed" can be marked, old ones are deleted.
-- Run on a THROWAWAY database after the setup scripts (see README.md). Raises an error on failure.
\set ON_ERROR_STOP 1
set client_min_messages = warning;

create or replace function pg_temp.ok(cond boolean, what text) returns void language plpgsql as $f$
begin if not coalesce(cond, false) then raise exception 'FAILED: %', what; end if; end $f$;
create or replace function pg_temp.fails(stmt text, what text) returns void language plpgsql as $f$
begin
  begin execute stmt; exception when others then return; end;
  raise exception 'FAILED (should have been refused): %', what;
end $f$;
create or replace function pg_temp.act(u text) returns void language sql as $f$
  select set_config('request.jwt.claim.sub', u, true), set_config('request.jwt.claim.role', 'authenticated', true);
$f$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- e01 CEO · e02 admin manager · e03 Sr · e04 Jr · e05 staff
insert into auth.users (id, email, invited_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000d0e01', 'wc-ceo@gss.test', now(), '{"full_name":"WC CEO"}'),
 ('00000000-0000-0000-0000-0000000d0e02', 'wc-mgr@gss.test', now(), '{"full_name":"WC Manager"}'),
 ('00000000-0000-0000-0000-0000000d0e03', 'wc-sr@gss.test',  now(), '{"full_name":"WC Senior"}'),
 ('00000000-0000-0000-0000-0000000d0e04', 'wc-jr@gss.test',  now(), '{"full_name":"WC Junior"}'),
 ('00000000-0000-0000-0000-0000000d0e05', 'wc-st@gss.test',  now(), '{"full_name":"WC Staff"}');
update profiles set status = 'active' where email like 'wc-%@gss.test';
update profiles set role = 'admin' where email = 'wc-ceo@gss.test';
update profiles set role = 'task_manager' where email = 'wc-mgr@gss.test';
update profiles set allocation_level = 'senior' where email = 'wc-sr@gss.test';
update profiles set allocation_level = 'junior' where email = 'wc-jr@gss.test';

-- The server writes chats (as the owner here)
insert into website_chats (id, token_hash, first_message, messages, message_count, lang) values
 ('d1000000-0000-0000-0000-000000000001', 'h', 'சோலார் விலை எவ்வளவு?', '[{"r":"u","t":"சோலார் விலை எவ்வளவு?"},{"r":"b","t":"₹2,22,080"}]', 2, 'ta');
insert into website_chats (id, token_hash, first_message, started_at) values
 ('d1000000-0000-0000-0000-000000000002', 'h', 'old chat', now() - interval '200 days');

-- Readers
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e01');
select pg_temp.ok((select count(*) = 2 from website_chats), 'CEO reads chats');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e02');
select pg_temp.ok((select count(*) = 2 from website_chats), 'admin manager reads chats');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e03');
select pg_temp.ok((select count(*) = 2 from website_chats), 'Sr Admin Manager reads chats');
-- Tamil kept exactly
select pg_temp.ok((select first_message = 'சோலார் விலை எவ்வளவு?' and messages -> 0 ->> 't' = 'சோலார் விலை எவ்வளவு?' from website_chats where id = 'd1000000-0000-0000-0000-000000000001'), 'Tamil text kept as typed');
-- Only "reviewed" can be changed
update website_chats set reviewed_at = now() where id = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.fails($f$update website_chats set first_message = 'changed' where id = 'd1000000-0000-0000-0000-000000000001'$f$, 'staff rewrite a chat');
select pg_temp.fails($f$insert into website_chats (token_hash, first_message) values ('x', 'fake')$f$, 'staff add a chat');
delete from website_chats;   -- no delete policy: nothing happens
commit;
select pg_temp.ok((select reviewed_by = '00000000-0000-0000-0000-0000000d0e03' from website_chats where id = 'd1000000-0000-0000-0000-000000000001'), 'reviewed by recorded');
select pg_temp.ok((select count(*) = 2 from website_chats), 'chats cannot be deleted by staff');

begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e04');
select pg_temp.ok((select count(*) = 0 from website_chats), 'Jr Admin Manager does not read chats');
commit;
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e05');
select pg_temp.ok((select count(*) = 0 from website_chats), 'staff do not read chats');
select pg_temp.fails($f$select website_chats_cleanup()$f$, 'staff run the clean-up');
commit;
begin; set local role anon; select set_config('request.jwt.claim.sub', '', true);
select pg_temp.ok((select count(*) = 0 from website_chats), 'the public cannot read chats');
commit;

-- 180-day clean-up
select pg_temp.ok(website_chats_cleanup() = 1, 'clean-up deletes the old chat');
select pg_temp.ok((select count(*) = 1 from website_chats), 'recent chat kept');

-- Server helpers: append, claim once after 15 quiet minutes, put back on failure; staff cannot call them
begin; set local role authenticated; select pg_temp.act('00000000-0000-0000-0000-0000000d0e01');
select pg_temp.fails($f$select website_chat_append('d1000000-0000-0000-0000-000000000001', '[]', null, null)$f$, 'CEO calls the server-only append');
select pg_temp.fails($f$select * from website_chats_claim(5)$f$, 'CEO calls the server-only claim');
commit;
select pg_temp.ok(website_chat_append('d1000000-0000-0000-0000-000000000001', '[{"r":"u","t":"my number 98765 43210"},{"r":"b","t":"ok"}]', '9876543210', null) = 4, 'append adds two messages');
select pg_temp.ok((select contact_phone = '9876543210' and messages -> 2 ->> 't' = 'my number 98765 43210' from website_chats where id = 'd1000000-0000-0000-0000-000000000001'), 'contact and text saved');
select pg_temp.ok((select count(*) = 0 from website_chats_claim(5)), 'nothing due while the chat is fresh');
update website_chats set last_message_at = now() - interval '16 minutes' where id = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) = 1 and min(prev_count) = 0 from website_chats_claim(5)), 'quiet chat claimed once, first transcript');
select pg_temp.ok((select count(*) = 0 from website_chats_claim(5)), 'not claimed twice');
select website_chats_unclaim('d1000000-0000-0000-0000-000000000001', 0, null);
select pg_temp.ok((select count(*) = 1 from website_chats_claim(5)), 'after a failed send it is due again');
select website_chat_append('d1000000-0000-0000-0000-000000000001', '[{"r":"u","t":"back again"}]', null, null);
update website_chats set last_message_at = now() - interval '16 minutes' where id = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok((select count(*) = 1 and min(prev_count) = 4 from website_chats_claim(5)), 'visitor wrote again: an updated transcript is due');
update website_chats set message_count = 199 where id = 'd1000000-0000-0000-0000-000000000001';
select pg_temp.ok(website_chat_append('d1000000-0000-0000-0000-000000000001', '[{"r":"u","t":"a"},{"r":"b","t":"b"}]', null, null) is null, 'a chat stops at 200 messages');

select 'ALL WEBSITE CHAT CHECKS PASSED';

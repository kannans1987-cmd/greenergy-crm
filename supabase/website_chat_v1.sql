-- ═══════════════════════════════════════════════════════════════
-- website_chat_v1.sql
-- Conversations from the website's chat assistant ("Greenergy Solar Assistant").
--   · Saved from the visitor's FIRST message (typed or a suggested question); opening the window alone saves nothing.
--   · Visitor text is kept exactly as typed (Tamil, English, Tanglish), with the assistant's replies.
--   · Written only by the CRM server (/api/website-chat, service role). Read by the CEO / Super Admin,
--     the admin manager and the Sr Admin Manager (Website chats page). Nobody can edit the conversation.
--   · Emails (sent by the server): a short alert on the first message, and the full transcript after
--     15 minutes without a new message (again if the visitor comes back and writes more).
--   · Kept 180 days, then deleted automatically (privacy).
-- The 15-minute check runs every 5 minutes through pg_cron + pg_net when Supabase has them,
-- otherwise when a chat is active, when a manager opens the dashboard, and once a day (Vercel cron).
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists website_chats (
  id                   uuid primary key default gen_random_uuid(),
  token_hash           text not null,                 -- only the visitor's browser tab holds the token
  started_at           timestamptz not null default now(),
  last_message_at      timestamptz not null default now(),
  lang                 text,                          -- language of the chat window when it started
  page                 text,                          -- page the chat started on
  user_agent           text,
  ip_hash              text,                          -- hashed, never the address itself (abuse limits only)
  first_message        text,
  messages             jsonb not null default '[]'::jsonb,   -- [{ r: 'u' | 'b', t, at, id? }]
  message_count        int not null default 0,
  contact_phone        text,                          -- found in what the visitor wrote, if they shared one
  contact_email        text,
  alert_sent_at        timestamptz,
  transcript_sent_at   timestamptz,
  transcript_count     int not null default 0,        -- messages included in the last transcript email
  reviewed_at          timestamptz,
  reviewed_by          uuid references profiles(id) on delete set null
);
create index if not exists website_chats_recent on website_chats (started_at desc);
create index if not exists website_chats_due on website_chats (last_message_at) where transcript_count < message_count;
create index if not exists website_chats_ip on website_chats (ip_hash, started_at);

alter table website_chats enable row level security;

create or replace function can_read_website_chats()
returns boolean language sql stable security definer set search_path = public as $$
  select is_manager() or exists (select 1 from profiles where id = auth.uid() and status = 'active'
                                   and role = 'employee' and allocation_level = 'senior');
$$;
grant execute on function can_read_website_chats() to authenticated;

drop policy if exists "website chats read" on website_chats;
create policy "website chats read" on website_chats for select using (can_read_website_chats());
drop policy if exists "website chats review" on website_chats;
create policy "website chats review" on website_chats for update using (can_read_website_chats()) with check (can_read_website_chats());
-- no insert / delete policies: only the server (service role) adds chats; old ones are deleted by the clean-up

-- Staff may only mark a chat reviewed (or not); the conversation itself cannot be changed
create or replace function website_chats_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if auth.uid() is null then return new; end if;   -- the server
  if (to_jsonb(new) - 'reviewed_at' - 'reviewed_by') is distinct from (to_jsonb(old) - 'reviewed_at' - 'reviewed_by') then
    raise exception 'A website chat cannot be changed.';
  end if;
  new.reviewed_by := case when new.reviewed_at is null then null else auth.uid() end;
  return new;
end;$$;
drop trigger if exists trg_website_chats_guard on website_chats;
create trigger trg_website_chats_guard before update on website_chats
  for each row execute function website_chats_guard();

-- Privacy: delete chats older than 180 days (called by the server's 15-minute check)
create or replace function website_chats_cleanup()
returns int language sql security definer set search_path = public as $$
  with gone as (delete from website_chats where started_at < now() - interval '180 days' returning 1)
  select count(*)::int from gone;
$$;
revoke all on function website_chats_cleanup() from public, anon, authenticated;
grant execute on function website_chats_cleanup() to service_role;

-- ── Server-only helpers (service role): append without races, claim due transcripts once ──
create or replace function website_chat_append(p_id uuid, p_items jsonb, p_phone text, p_email text)
returns int language sql security definer set search_path = public as $$
  update website_chats
     set messages = messages || p_items,
         message_count = message_count + jsonb_array_length(p_items),
         last_message_at = now(),
         contact_phone = coalesce(p_phone, contact_phone),
         contact_email = coalesce(p_email, contact_email)
   where id = p_id and message_count + jsonb_array_length(p_items) <= 200
  returning message_count;
$$;

-- Chats quiet for 15 minutes with messages not yet emailed: mark them sent and return them (with the
-- previous count, to tell a first transcript from an update). Each chat is claimed by one caller only.
create or replace function website_chats_claim(p_limit int default 10)
returns table (id uuid, started_at timestamptz, lang text, page text, messages jsonb, contact_phone text, contact_email text,
               prev_count int, prev_sent timestamptz)
language sql security definer set search_path = public as $$
  with due as (
    select c.id, c.transcript_count, c.transcript_sent_at from website_chats c
     where c.transcript_count < c.message_count and c.last_message_at < now() - interval '15 minutes'
     order by c.last_message_at limit greatest(1, least(p_limit, 50))
     for update skip locked
  ), upd as (
    update website_chats w set transcript_count = w.message_count, transcript_sent_at = now()
      from due where w.id = due.id
    returning w.id, w.started_at, w.lang, w.page, w.messages, w.contact_phone, w.contact_email, due.transcript_count, due.transcript_sent_at
  )
  select * from upd;
$$;

-- Sending failed: put the chat back so the next check tries again
create or replace function website_chats_unclaim(p_id uuid, p_count int, p_sent timestamptz)
returns void language sql security definer set search_path = public as $$
  update website_chats set transcript_count = p_count, transcript_sent_at = p_sent where id = p_id;
$$;
revoke all on function website_chat_append(uuid, jsonb, text, text), website_chats_claim(int), website_chats_unclaim(uuid, int, timestamptz) from public, anon, authenticated;
grant execute on function website_chat_append(uuid, jsonb, text, text), website_chats_claim(int), website_chats_unclaim(uuid, int, timestamptz) to service_role;

-- Every 5 minutes: ask the CRM to email transcripts that are due (needs pg_cron and pg_net; skipped otherwise)
do $$
begin
  begin
    create extension if not exists pg_net;
  exception when others then
    raise notice 'pg_net is not available; transcripts are checked when chats are active, when the dashboard is opened and daily.';
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('greenergy-chat-transcripts', '*/5 * * * *',
      $c$select net.http_get('https://greenergy-crm.vercel.app/api/website-chat?sweep=1')$c$);
  end if;
exception when others then
  raise notice 'Could not schedule the transcript check: %', sqlerrm;
end $$;

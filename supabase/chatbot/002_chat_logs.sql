-- ═══════════════════════════════════════════════════════════════
-- chatbot/002_chat_logs.sql — Greenergy Guide: question log, 👍 / 👎 feedback and usage limits (Phase 3, 24 Dec 2026)
--
--  * Every question and answer is logged (who, page, model, tokens, time taken, whether it was documented).
--    Only the CEO / Super Admin can read the log (Phase 5 adds a report page).
--  * Nobody writes the log directly: /api/chat calls chat_log_add(), which stamps the signed-in person itself,
--    so no one can write a log entry as someone else.
--  * chat_usage() tells /api/chat how many questions this person asked in the last minute and today
--    (limits: 10 a minute, 100 a day; set in app/api/chat/route.ts).
--  * Logs older than 180 days are deleted every night (pg_cron). Change the period here if you decide otherwise.
-- Needs is_staff() and is_admin() (schema). Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists chat_logs (
  id                 bigint generated always as identity primary key,
  staff_id           uuid not null references profiles(id) on delete cascade,
  conversation_id    uuid,
  question           text not null,
  answer             text,
  language           text check (language in ('en', 'ta', 'mixed')),
  role_key           text,
  page_path          text,
  model              text,
  tools_used         text[] not null default '{}',
  input_tokens       int,
  output_tokens      int,
  cache_read_tokens  int,
  cache_write_tokens int,
  latency_ms         int,
  status             text not null default 'ok'
                     check (status in ('ok', 'not_documented', 'refused', 'max_tokens', 'error')),
  created_at         timestamptz not null default now()
);
create index if not exists chat_logs_staff_time on chat_logs (staff_id, created_at desc);
create index if not exists chat_logs_time       on chat_logs (created_at desc);

create table if not exists chat_feedback (
  id          bigint generated always as identity primary key,
  chat_log_id bigint not null references chat_logs(id) on delete cascade,
  staff_id    uuid not null references profiles(id) on delete cascade,
  rating      smallint not null check (rating in (-1, 1)),
  comment     text,
  created_at  timestamptz not null default now(),
  unique (chat_log_id, staff_id)
);

alter table chat_logs     enable row level security;
alter table chat_feedback enable row level security;
drop policy if exists "chat_logs_admin_read" on chat_logs;
create policy "chat_logs_admin_read" on chat_logs for select using (is_admin());
drop policy if exists "chat_feedback_admin_read" on chat_feedback;
create policy "chat_feedback_admin_read" on chat_feedback for select using (is_admin());
revoke all on chat_logs, chat_feedback from anon;
grant select on chat_logs, chat_feedback to authenticated;   -- RLS above: CEO / Super Admin only

-- Write one question and answer for the signed-in person; returns the log id (for 👍 / 👎)
create or replace function chat_log_add(
  p_conversation_id uuid, p_question text, p_answer text, p_language text, p_role_key text, p_page_path text,
  p_model text, p_tools_used text[], p_input_tokens int, p_output_tokens int, p_cache_read_tokens int,
  p_cache_write_tokens int, p_latency_ms int, p_status text)
returns bigint language plpgsql security definer set search_path = public as $$
declare new_id bigint;
begin
  if auth.uid() is null or not is_staff() then raise exception 'Not allowed'; end if;
  insert into chat_logs (staff_id, conversation_id, question, answer, language, role_key, page_path, model, tools_used,
                         input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, latency_ms, status)
  values (auth.uid(), p_conversation_id, left(p_question, 4000), left(p_answer, 20000),
          case when p_language in ('en', 'ta', 'mixed') then p_language end, left(p_role_key, 40), left(p_page_path, 200),
          left(p_model, 60), coalesce(p_tools_used, '{}'), p_input_tokens, p_output_tokens, p_cache_read_tokens,
          p_cache_write_tokens, p_latency_ms,
          case when p_status in ('ok', 'not_documented', 'refused', 'max_tokens', 'error') then p_status else 'ok' end)
  returning id into new_id;
  return new_id;
end;$$;

-- 👍 / 👎 on one of your own answers (pressing again changes it)
create or replace function chat_feedback_set(p_chat_log_id bigint, p_rating smallint, p_comment text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not is_staff() then raise exception 'Not allowed'; end if;
  if p_rating not in (-1, 1) then raise exception 'Rating must be 1 or -1'; end if;
  if not exists (select 1 from chat_logs where id = p_chat_log_id and staff_id = auth.uid()) then
    raise exception 'Not found';
  end if;
  insert into chat_feedback (chat_log_id, staff_id, rating, comment)
  values (p_chat_log_id, auth.uid(), p_rating, nullif(btrim(left(p_comment, 500)), ''))
  on conflict (chat_log_id, staff_id) do update set rating = excluded.rating, comment = excluded.comment, created_at = now();
end;$$;

-- How many questions the signed-in person asked in the last minute and today (India time)
create or replace function chat_usage()
returns table (last_minute int, today int) language sql stable security definer set search_path = public as $$
  select count(*) filter (where created_at > now() - interval '1 minute')::int,
         count(*) filter (where created_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'))::int
    from chat_logs
   where staff_id = auth.uid() and created_at > now() - interval '1 day';
$$;

revoke execute on function chat_log_add(uuid, text, text, text, text, text, text, text[], int, int, int, int, int, text) from public, anon;
revoke execute on function chat_feedback_set(bigint, smallint, text) from public, anon;
revoke execute on function chat_usage() from public, anon;
grant execute on function chat_log_add(uuid, text, text, text, text, text, text, text[], int, int, int, int, int, text) to authenticated;
grant execute on function chat_feedback_set(bigint, smallint, text) to authenticated;
grant execute on function chat_usage() to authenticated;

-- Retention: delete logs older than 180 days, every night at 3:45 AM India time (22:15 UTC)
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('chat_logs_retention', '15 22 * * *',
      $job$delete from public.chat_logs where created_at < now() - interval '180 days'$job$);
  end if;
end $$;

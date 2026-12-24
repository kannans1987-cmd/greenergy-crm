-- Greenergy Guide: 001_help_tables + 002_chat_logs + 010_help_seed in one run (24 Dec 2026). Safe to run more than once.

-- ════════ 001_help_tables.sql ════════
-- ═══════════════════════════════════════════════════════════════
-- chatbot/001_help_tables.sql — Help content for the Greenergy Guide (Phase 1, 24 Dec 2026)
--
--  * role_guides: one row per role and language. For the four key roles (sr_admin, jr_admin, project_manager,
--    office_assistant) the duties come live from Role Checklist (role_items); the row holds the rest
--    (summary, who to ask, hand-offs). use_role_items = true says so.
--  * help_articles: workflow, job card, task how-tos, screen guides, FAQ, glossary, policy. Searched with
--    Postgres full-text search (English + 'simple', so Tamil words match too).
--  * Staff sign in with Supabase, so the Guide reads these with the person's own session (Option A):
--    any active staff member may read PUBLISHED rows; only the CEO may add or change them (for now through the
--    Supabase table editor or the seed SQL; Phase 5 adds an editor page).
--  * Content is written in docs/help-content/*.md and turned into upsert SQL by
--    node docs/help-content/build-sql.mjs (everything arrives unpublished: published = false).
-- Needs is_staff() and is_admin() (schema). Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

create table if not exists role_guides (
  id             bigint generated always as identity primary key,
  role_key       text not null check (role_key in ('ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager',
                                                   'bdm', 'office_assistant', 'field_crew', 'sales_staff', 'intern', 'staff')),
  language       text not null default 'en' check (language in ('en', 'ta')),
  title          text not null,                 -- as the CRM shows it, e.g. 'Sr Admin Manager'
  summary        text not null,                 -- 3–6 lines, shown to other roles
  body_md        text not null,                 -- full guide, shown to people in this role
  use_role_items boolean not null default false, -- duties come live from role_items (Role Checklist)
  version        int not null default 1,
  published      boolean not null default false,
  owner_name     text,
  updated_by     uuid references profiles(id),
  updated_at     timestamptz not null default now(),
  unique (role_key, language)
);

-- Keywords as one line of text, for the search column (array_to_string itself is not immutable)
create or replace function help_keywords_text(p text[]) returns text
  language sql immutable parallel safe as $$ select coalesce(array_to_string(p, ' '), '') $$;

create table if not exists help_articles (
  id               bigint generated always as identity primary key,
  slug             text not null,
  language         text not null default 'en' check (language in ('en', 'ta')),
  category         text not null check (category in ('workflow', 'job_card', 'task_howto', 'screen_guide', 'faq', 'glossary', 'policy')),
  title            text not null,
  body_md          text not null,
  applies_to_roles text[] not null default '{}',   -- role_guides.role_key values; empty = everyone
  page_paths       text[] not null default '{}',   -- CRM pages it explains, e.g. '/staff/tasks' ("how do I use this page?")
  keywords         text[] not null default '{}',
  always_in_prompt boolean not null default false, -- core guides the Guide always has in front of it
  sort_order       int not null default 100,
  version          int not null default 1,
  published        boolean not null default false,
  owner_name       text,
  updated_by       uuid references profiles(id),
  updated_at       timestamptz not null default now(),
  fts              tsvector generated always as (
                     setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                     setweight(to_tsvector('simple',  help_keywords_text(keywords)), 'A') ||
                     setweight(to_tsvector('english', coalesce(body_md, '')), 'B') ||
                     setweight(to_tsvector('simple',  coalesce(body_md, '')), 'C')
                   ) stored,
  unique (slug, language)
);
create index if not exists help_articles_fts_idx  on help_articles using gin (fts);
create index if not exists help_articles_page_idx on help_articles using gin (page_paths);

-- Stamp who changed it and when; bump the version when the text changes
create or replace function help_content_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  if tg_op = 'UPDATE' and (new.body_md is distinct from old.body_md or new.title is distinct from old.title) then
    new.version := old.version + 1;
  end if;
  return new;
end;$$;
drop trigger if exists trg_role_guides_stamp on role_guides;
create trigger trg_role_guides_stamp before insert or update on role_guides for each row execute function help_content_stamp();
drop trigger if exists trg_help_articles_stamp on help_articles;
create trigger trg_help_articles_stamp before insert or update on help_articles for each row execute function help_content_stamp();

alter table role_guides   enable row level security;
alter table help_articles enable row level security;

drop policy if exists "role_guides_read" on role_guides;
create policy "role_guides_read" on role_guides for select using (is_admin() or (published and is_staff()));
drop policy if exists "role_guides_ceo" on role_guides;
create policy "role_guides_ceo" on role_guides for all using (is_admin()) with check (is_admin());

drop policy if exists "help_articles_read" on help_articles;
create policy "help_articles_read" on help_articles for select using (is_admin() or (published and is_staff()));
drop policy if exists "help_articles_ceo" on help_articles;
create policy "help_articles_ceo" on help_articles for all using (is_admin()) with check (is_admin());

revoke all on role_guides, help_articles from anon;
grant select, insert, update, delete on role_guides, help_articles to authenticated;   -- RLS above decides

-- Search for the Guide: published articles this person's role may see, best matches first
create or replace function help_search(p_query text, p_role text default null, p_language text default null, p_limit int default 5)
returns table (slug text, language text, category text, title text, body_md text, updated_at timestamptz, rank real)
language sql stable security invoker set search_path = public as $$
  select a.slug, a.language, a.category, a.title, a.body_md, a.updated_at,
         ts_rank(a.fts, websearch_to_tsquery('english', p_query)) + ts_rank(a.fts, websearch_to_tsquery('simple', p_query)) as rank
    from help_articles a
   where a.published
     and (cardinality(a.applies_to_roles) = 0 or p_role is null or p_role = any (a.applies_to_roles))
     and (p_language is null or a.language = p_language)
     and (a.fts @@ websearch_to_tsquery('english', p_query) or a.fts @@ websearch_to_tsquery('simple', p_query))
   order by rank desc, a.sort_order
   limit least(greatest(coalesce(p_limit, 5), 1), 10);
$$;
revoke execute on function help_search(text, text, text, int) from public, anon;
grant execute on function help_search(text, text, text, int) to authenticated;

-- ════════ 002_chat_logs.sql ════════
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

-- ════════ 010_help_seed.sql ════════
-- Generated by docs/help-content/build-sql.mjs on 2026-12-24. Do not edit here: edit the Markdown and run it again.
-- Needs supabase/chatbot/001_help_tables.sql. Safe to run more than once.
-- 30 articles, 12 role guides; 21 still have <TO FILL> and stay unpublished.
begin;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('daily-routine-in-crm', 'en', 'policy', 'Your day in the CRM', $h$# Your day in the CRM

What the CRM expects every working day. What applies to you depends on your role:

1. **Clock In** on **Attendance** when you start, and **Clock Out** when you leave. Site crew clock in again at each site.
2. Check **My Tasks** and the **Dashboard**: work given to you, and for givers, tasks under **To confirm**.
3. Keep your tasks moving: **Doing** when you start, **Completion Notes** as you go, **Done** when finished.
4. Field work: fill in your **field job card** (**Add Daily Log** and the other tabs) on **Job Cards**.
5. Project officers and the Project Manager: keep the project's **milestones** up to date.
6. **Daily Report**: admin managers, Sr / Jr Admin Managers, Project Managers and office staff write one every day.
7. **Role Checklist**: the Sr Admin, Jr Admin, Project Manager and Office Assistant tick their daily checks with proof.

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

Reviewers: the CEO always, plus anyone the CEO ticks. Otherwise the admin managers and Sr Admin Managers review automatically. Nobody reviews their own report. Sundays and approved full-day leave are never counted as missing.$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant']::text[], array['/staff/daily-report']::text[], array['daily report', 'DPR', 'report', 'work done', 'plan for tomorrow', 'late', 'review', 'send back']::text[], false, 31, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('role-checklist', 'en', 'screen_guide', 'Role Checklist', $h$# Role Checklist

For the four key roles: **Sr Admin cum Accounts Manager**, **Jr Admin Manager**, **Project Manager** and **Office Assistant**.

- **My role** lists your duties.
- The checklist lists what to do daily, weekly (on a set weekday) or monthly (by a set date), and the proof to show for each item.
- For each item mark **Done** (with proof), **Not applicable** or **Not done** (with the reason), then **Save checklist**. Entries can be made for today or yesterday only.
- A reviewer marks each entry OK or sends it back with a reason. An entry reviewed OK is locked.
- The CEO can reword, add, switch off or re-assign items, and decides who follows which role.$h$, array['ceo', 'super_admin', 'sr_admin', 'jr_admin', 'project_manager', 'office_assistant']::text[], array['/staff/role-work']::text[], array['role checklist', 'duties', 'my role', 'checks', 'proof', 'daily', 'weekly', 'monthly']::text[], false, 32, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('attendance', 'en', 'screen_guide', 'Attendance', $h$# Attendance

1. Open **Attendance** and press **Clock In**. The CRM records your location.
2. Press **Clock Out** when you leave. Going for lunch? Clock out, then clock in again at the office when you are back.
3. Site crew: **Clock in again when you reach the next site**.
4. Forgot to clock out yesterday? Use **Forgot to clock out**.

Clocking out without a location is allowed, but it is marked for the CEO to check.
<TO FILL: office hours, the late rule and the lunch time, as the CEO has set them.>$h$, array[]::text[], array['/staff/attendance']::text[], array['attendance', 'clock in', 'clock out', 'lunch', 'forgot to clock out', 'location', 'வருகை']::text[], false, 33, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('leave', 'en', 'screen_guide', 'Applying for leave or permission', $h$# Applying for leave or permission

1. Open **Leave** and choose the kind of leave, or **Permission** for a few hours.
2. Pick the dates (or the times for a permission), write the reason and send it.
3. Approval has two levels: the Sr Admin Manager (or an admin manager) first, then the CEO. Nobody decides their own leave.

The leave rules (notice needed, paid days, medical certificate for sick leave) are set by the CEO in **Business rules**. <TO FILL: a short plain summary of the current rules, if staff should get it from the Guide.> For questions about your own leave balance or pay, ask the Sr Admin Manager.$h$, array[]::text[], array['/staff/leave']::text[], array['leave', 'permission', 'casual leave', 'sick leave', 'apply leave', 'approval', 'விடுப்பு']::text[], false, 34, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('glossary', 'en', 'glossary', 'Glossary: words used in the CRM', $h$# Glossary: words used in the CRM

The meanings are general solar and CRM terms. <TO FILL: Kannan to check the meanings and the Tamil.>

| Term | Meaning | Tamil (everyday) |
|---|---|---|
| Enquiry | A customer asking about solar. The first stage of a quotation | விசாரணை |
| Quotation | The price offer to the customer, approved by the CEO before sharing | விலைப்புள்ளி |
| HOT / COLD | How likely the customer is to buy soon. HOT is needed before a job card | HOT / COLD (வாய்ப்பு அதிகம் / குறைவு) |
| Numbered job card | The project created from an accepted quotation, with its job number and milestones | எண் இட்ட job card (project) |
| Field job card | One person's record of site work on a project: materials, daily log, manpower, expenses, tests | களப் பணி job card |
| Milestone | A step of the project from order to end of life, with planned and actual dates | படிநிலை |
| OVERDUE | Past the planned date and not done | தாமதம் |
| Task | A piece of work given to a person, with a day and priority | Task (வேலை) |
| To confirm | Done tasks waiting for the giver to check and close | உறுதிசெய்ய |
| Blocked | Stuck. Cannot go on until something is sorted out | தடை |
| WIP limit | The most tasks one person may have in Doing at once | ஒரே நேரத்தில் செய்யும் வேலை வரம்பு |
| DPR / Daily Report | The end-of-day report of managers and office staff | தினசரி அறிக்கை |
| kW / kWp | System size (kilowatt peak of the panels) | கிலோவாட் |
| DCR panel | Panels made in India with Indian cells (Domestic Content Requirement), needed for the PM Surya Ghar subsidy | DCR panel |
| On-grid | A system connected to the electricity board's grid, without batteries | On-grid |
| DISCOM | The electricity distribution company (the electricity department) | மின்சார வாரியம் |
| Net meter | The meter that counts power taken from and given to the grid | நெட் மீட்டர் |
| PM Surya Ghar | The central government's rooftop solar subsidy scheme for homes | PM Surya Ghar மானியத் திட்டம் |
| Subsidy | Government money paid back for a home system: central, plus a state part in Puducherry / Tamil Nadu | மானியம் |
| Commissioning | Switching the system on officially after tests and inspection | இயக்கத் தொடக்கம் |
| AMC | Annual Maintenance Contract: paid yearly servicing | ஆண்டு பராமரிப்பு ஒப்பந்தம் |
| LA | Lightning Arrester | மின்னல் தாங்கி |
| BOM | Bill of Materials: the list of items for the job | பொருள் பட்டியல் |
| NCR | Non-Conformance Report: a record of something not done to standard | குறைபாட்டு அறிக்கை |
| GST | Goods and Services Tax on the invoice | GST |
| Advance | The first payment that confirms the order | முன்பணம் |$h$, array[]::text[], array[]::text[], array['meaning', 'what is', 'glossary', 'term', 'அர்த்தம்', 'சொல்']::text[], true, 5, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-two-kinds', 'en', 'job_card', 'Numbered job card and field job card: how they fit together', $h$# Numbered job card and field job card

They are one continuous record of the same job:

- **Numbered job card**: the project itself, with its job number. It is created from the accepted quotation with **Create numbered job card**. It lives on **Projects & Milestones** and holds the customer and site details, the milestones, the commissioning checklist, payments and invoices. One per job.
- **Field job card**: one for each person working on that project, shown under the project as **Field job cards (team)** and on the **Job Cards** menu. It records the site work: materials issued, daily work logs, manpower, expenses, tests and completion notes.

Milestones say *where the job has got to*; field job cards say *what was done on site, by whom, with what*. Closing the project closes its field job cards.$h$, array[]::text[], array['/staff/job-cards', '/staff/projects']::text[], array['job card', 'field job card', 'numbered job card', 'job number', 'difference', 'which job card']::text[], true, 10, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-field', 'en', 'job_card', 'Field job card: what to fill at each stage', $h$# Field job card: what to fill at each stage

Screen: **Job Cards** → open the card. The bar at the top shows nine stages: **Approved → Generated → Materials → Install → Manpower → Expenses → Testing → Completion → Closed**. Press a stage to open its tab.

Who sees a card: the person it belongs to, managers and the Project Manager. Only **managers and the Project Manager** see **Next Stage →** and **Close & Sign Off Job Card**. Entries can be added while the card is **ACTIVE**.

## Materials: Add Material
| Field | Required | Notes |
|---|---|---|
| **Item Name** | Yes | Panel, Inverter, Battery (48V), Structure, DC Cable, AC Cable, Earth Cable, LA (Lightning Arrester), DCDB, Conduits, Transport, Civil Block, Installation Charge, Other (Custom) |
| **Custom Item Name** | Yes, for Other (Custom) | |
| **No. of Panels**, **Watts per Panel (Wp)**, **Price per Wp (₹)** | Yes, for Panel | Quantity and cost are worked out from these |
| **Quantity** and unit | Yes | |
| **Unit Cost (₹)**, **Supplier**, **Serial / Batch No.**, **Issue Date**, **Notes** | No | |

## Install: Add Daily Log
| Field | Required | Notes |
|---|---|---|
| **Date**, **Time** | No | Today and now by default |
| **Hours** | No | Added to the card's **Total Hours** |
| **Work Done Today** | **Yes** | What was done on site today |
| **Materials Used**, **Observations / Issues** | No | |
| **Site Photos** | No | |

## Manpower: Add Entry
**Worker**, **Date**, **Check In**, **Check Out**, **Hours Worked** (required), **Role**, **Work Summary**.

## Expenses
**Category** (Travel, Tools & Equipment, Safety Equipment, Miscellaneous Supplies, Food & Accommodation, Permits & Inspections, Subcontractor, Equipment Rental, Other), **Amount (₹)** (required), **Description** (required), **Date**, **Vendor**, **Receipt Photo**. Only the CEO or Admin manager can approve an expense.

## Testing
**Test Type** (required: String Test (Voc/Isc), Inverter Power-On, Earthing/Grounding, Load Test, Insulation Resistance, Polarity Check, Grid Synchronisation, Visual Inspection, Performance Test …), **Result** (required: Pass / Fail / Conditional), **Measured Value**, **Expected Value**, **Test Date**, **Notes**, **Test Photos**.

## Completion
**Completion Notes & Remarks**: final notes, remarks and anything pending for handover. Press save to keep them.
<TO FILL: the **Completion Checklist** ticks on this tab are not saved yet. Fix them in the CRM, or tell staff not to rely on them.>

## Closed
A manager or the Project Manager presses **Close & Sign Off Job Card**. The card shows **Job Card Closed** with the sign-off time. Closing the project also closes it.$h$, array[]::text[], array['/staff/job-cards']::text[], array['field job card', 'materials', 'daily log', 'work log', 'manpower', 'expenses', 'testing', 'completion', 'sign off', 'stage', 'photos']::text[], true, 11, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('job-card-numbered', 'en', 'job_card', 'Numbered job card: the project page', $h$# Numbered job card: the project page

Screen: **Projects & Milestones** → open the project.

Who can see a project: managers, the Project Manager, the project's appointed officer, the people on its team, the sales person on its quotation, and people with invoice access.

What is on the page, top to bottom:
1. **This project has no numbered job card yet** (managers only, for projects started before the CRM). Fill in what you know, and the CRM issues the job card and marks the milestones already finished.
2. The project's details: system, order value, customer, site.
3. **Closing the job card**: what is still needed before the project can be completed. See *Closing the job card*.
4. **Cradle-to-grave milestones**. See *Numbered job card: the milestones*.
5. **Commissioning checklist**: for the team and the officer.
6. Critical path, Quality (inspections and NCRs), Job costing (for people with access), invoices and the **Payment schedule** (managers and invoice access).
7. **Field job cards (team)**.

Customer name, mobile, address, capacity, start date, target commissioning, status and notes can be changed by managers, the officer and the Project Manager. Press **Save** after changing them.$h$, array[]::text[], array['/staff/projects']::text[], array['project page', 'numbered job card', 'customer details', 'commissioning checklist', 'payment schedule', 'invoice', 'quality', 'critical path', 'costing']::text[], false, 12, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-dashboard', 'en', 'screen_guide', 'Screen: Dashboard', $h$# Screen: Dashboard (**Home**)
Your day at a glance: clock-in status, your work and alerts. Managers also see the team's leave and the business target.
Who uses it: everyone.$h$, array[]::text[], array['/staff/dashboard']::text[], array['dashboard', 'home', 'today']::text[], false, 50, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-tasks', 'en', 'screen_guide', 'Screen: My Tasks', $h$# Screen: My Tasks
Work given to you, and for givers, work you gave.
- **List** / **Board** views for everyone. **Day plan** and **Flow** for people who give tasks.
- Tabs: **To confirm** (givers, when something is waiting), **pending**, **in progress**, **completed**, **all**.
- Filters: which work (tasks, quotation work or both) and whose tasks.
- **Assign Task**: for people who give tasks.
See: *How to create and assign a task*, *How to update your task every day*, *How to finish a task*.$h$, array[]::text[], array['/staff/tasks']::text[], array['my tasks', 'tasks', 'board', 'list', 'day plan', 'flow']::text[], false, 51, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-quotations', 'en', 'screen_guide', 'Screen: Quotations', $h$# Screen: Quotations
Enquiry → site visit → quotation → CEO approval → customer → follow-up (hot / cold) → accepted → job card.
- Everyone sees the quotations they are assigned to. Managers, Sr / Jr Admin Managers and people with quotation access see all.
- Other parts: the board of stages, **Log phone enquiry**, a new quotation, and duplicates.
See: *Enquiry to job card*.$h$, array[]::text[], array['/staff/quotations', '/staff/quotations/board', '/staff/quotations/new', '/staff/quotations/enquiry', '/staff/quotations/duplicates']::text[], array['quotations', 'enquiry', 'new quotation', 'board', 'duplicates', 'log phone enquiry']::text[], false, 52, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-projects', 'en', 'screen_guide', 'Screen: Projects & Milestones', $h$# Screen: Projects & Milestones
Numbered job cards from accepted, hot quotations, tracked from order to end of life. Open a project for its milestones, closing list, commissioning checklist and field job cards.
See: *Numbered job card: the project page*, *Numbered job card: the milestones*, *Closing the job card*.$h$, array[]::text[], array['/staff/projects', '/staff/projects/ongoing']::text[], array['projects', 'milestones', 'numbered job card', 'ongoing']::text[], false, 53, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-job-cards', 'en', 'screen_guide', 'Screen: Job Cards', $h$# Screen: Job Cards
Field job cards. Staff see their own; managers and the Project Manager see everyone's. Open a card to record materials, daily logs, manpower, expenses, tests and completion.
See: *Field job card: what to fill at each stage*.$h$, array[]::text[], array['/staff/job-cards']::text[], array['job cards', 'field job card', 'my job cards']::text[], false, 54, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-service', 'en', 'screen_guide', 'Screen: Service & AMC', $h$# Screen: Service & AMC
Service jobs and maintenance contracts (AMC) for installed systems.
<TO FILL: how a complaint is logged, who is given the service job, how it is closed.>$h$, array[]::text[], array['/staff/service']::text[], array['service', 'AMC', 'maintenance contract', 'complaint', 'service ticket']::text[], false, 55, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-planning', 'en', 'screen_guide', 'Screen: Weekly planning', $h$# Screen: Weekly planning
Last Planner: look ahead, clear constraints, promise only what can be done, and learn from what was not.
<TO FILL: who plans, and on which day of the week.>$h$, array[]::text[], array['/staff/planning']::text[], array['weekly planning', 'last planner', 'constraints', 'commitments']::text[], false, 56, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-quality', 'en', 'screen_guide', 'Screen: Quality', $h$# Screen: Quality
Inspect, record what went wrong (NCR), fix the root cause, and check that it worked. Inspections and NCRs also show on each project page.
<TO FILL: who inspects, and at which stages.>$h$, array[]::text[], array['/staff/quality']::text[], array['quality', 'inspection', 'NCR', 'ISO 9001', 'non-conformance']::text[], false, 57, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-improve', 'en', 'screen_guide', 'Screen: Improve', $h$# Screen: Improve
Kaizen: small improvements by everyone. Post an idea and vote on others. Also on this screen: **RACI** (who does what in each process) and **Bottlenecks** (where work waits).$h$, array[]::text[], array['/staff/improve']::text[], array['improve', 'kaizen', 'idea', 'RACI', 'bottleneck', 'suggestion']::text[], false, 58, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-manage', 'en', 'screen_guide', 'Screens for managers (Manage menu)', $h$# Screens for managers (Manage menu)
| Menu item | What it is for | Who sees it |
|---|---|---|
| **Control room** | What is stuck today: fix from the top down | Managers |
| **Website chats** | Chats from the public website | Managers, Sr Admin Manager |
| **Sales insights** | Where enquiries come from, where they drop out and why | Managers, BDM |
| **Pipeline review** | Weekly review, weighted forecast, win rate, deal size and sales velocity | Managers, BDM |
| **Money & subsidy** | What customers owe, and where net-meter and subsidy files are waiting | Managers |
| **Job costing** | Budget against actual cost and earned value on every job card, before GST | People with "prices and margin" access |
| **Invoices & GST** | Monthly invoice register for accounts and the GST return | Managers, people with invoice access |
| **Referrals & groups** | New customers through the ones you already have | Managers |$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'bdm']::text[], array['/staff/control', '/staff/website-chats', '/staff/insights', '/staff/pipeline', '/staff/money', '/staff/costing', '/staff/invoices', '/staff/growth', '/staff/receipts']::text[], array['control room', 'website chats', 'sales insights', 'pipeline review', 'money', 'subsidy', 'job costing', 'invoices', 'GST', 'referrals', 'receipts']::text[], false, 59, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-admin', 'en', 'screen_guide', 'Screens for the CEO (Admin menu)', $h$# Screens for the CEO (Admin menu)
| Menu item | What it is for |
|---|---|
| **Admin Dashboard** | Operations overview |
| **User Management** | Approve registrations and manage each person's access (levels, quotation / invoice / price access, Daily Report, monitor and more) |
| **All Projects** | Create and manage projects |
| **Price List** | Supplier purchase prices used to price every quotation. The CEO and people the CEO allows. |
| **Pricing Settings** | Rates for the automatic quotation estimate |
| **Reports** | Reports |
| **Business rules** | Your decisions, written once, applied every time |
| **Super Admin activity** | Every change made by a Super Admin. CEO only. |$h$, array['ceo', 'super_admin']::text[], array['/staff/admin', '/staff/admin/users', '/staff/admin/projects', '/staff/admin/pricing', '/staff/admin/reports', '/staff/admin/rules', '/staff/admin/super-activity', '/staff/price-list']::text[], array['admin', 'user management', 'price list', 'pricing', 'reports', 'business rules', 'super admin']::text[], false, 60, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('screen-profile', 'en', 'screen_guide', 'Screen: My profile', $h$# Screen: My profile
Your details and photo, and the **Language** choice (**English** / **தமிழ்**). The language switch is also at the bottom of the menu.$h$, array[]::text[], array['/staff/profile']::text[], array['profile', 'photo', 'language', 'tamil', 'english', 'password']::text[], false, 61, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-create-assign', 'en', 'task_howto', 'How to create and assign a task', $h$# How to create and assign a task

Who can give tasks:

| Who | May give tasks to |
|---|---|
| CEO, Admin manager, Sr Admin Manager | Anyone active |
| Jr Admin Manager, Project Manager | Anyone except a Sr Admin Manager |
| Business Development Manager | The sales team, people the CEO ticked as "BDM's team", and themselves |

Other staff cannot create tasks. They receive them.

1. Open **My Tasks**.
2. Press **Assign Task**. The **Create & Assign Task** form opens.
3. Type the **Task title** (required) and, if useful, a **Description (optional)**.
4. Under **Assign to**, tick one or more people. Each person gets their own copy, and people given the same task on the same day see each other under **Your team today**.
5. Choose **Link to project…** if the work is for a job, the **Priority** (**High**, **Medium** or **Low**) and the **Day**.
6. For site crew (technicians, helpers, electricians, site engineers …), **Start**, **End** and **Site / location** are required. The site can be left out when a project is chosen. The CRM refuses to book a person for two tasks at the same time.
7. Press the create button. The task starts in **To do** (pending), and each person is notified.$h$, array['ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'bdm']::text[], array['/staff/tasks']::text[], array['create task', 'assign task', 'new task', 'give work', 'allocate', 'team task', 'Assign Task']::text[], true, 20, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-daily-update', 'en', 'task_howto', 'How to update your task every day', $h$# How to update your task every day

1. Open **My Tasks**. Use the **List** view, or the **Board** view to drag cards.
2. Open the task card. Under **Update Status**, press **in progress** when you start.
3. Write what you did in **Completion Notes** and press **Save Notes**. Notes can be added once the task is in progress, in review or completed.
4. If you are stuck, flag it **Blocked?** on the **Board** and say what is blocking it. The person who gave the task is told at once, and blocked cards go to the top.

Good to know:
- Each person can have only a few tasks in **Doing** at once (3 unless the CEO changes it). Finish one, or move it on, before starting another.
- A card that stays in the same column for days turns amber.
- The person doing a task can change its status, notes and blocked flag. The title, people, dates and priority are changed by the person who gave it.
- <TO FILL: when staff should update their tasks each day, e.g. before 6 PM, and what a good update says.>$h$, array[]::text[], array['/staff/tasks']::text[], array['update task', 'daily update', 'progress', 'notes', 'blocked', 'board', 'doing', 'Completion Notes']::text[], true, 21, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order, published = false;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-finish-close', 'en', 'task_howto', 'How to finish a task, and how the giver confirms and closes it', $h$# How to finish a task, and how the giver confirms and closes it

**The person doing the task**
1. When the work is finished, open the task and press **completed** under **Update Status**, or move the card to **Done** on the **Board**.
2. Write what was done in **Completion Notes** and press **Save Notes**.
3. The task now shows **Waiting for confirmation**, and the person who gave it is told.
4. If they send it back, it returns to **To do** with **Sent back:** and the reason. Do the remaining work and mark it Done again.
5. Once it is confirmed it shows **🔒 Closed** and can no longer be changed. Ask the person who gave it if it needs to be reopened.

If you want the giver to look at your work *before* you finish, move the task to **Review**. They are told.

**The person who gave the task** (or the CEO / Admin manager)
1. Open **My Tasks**. Tasks waiting for you appear under the **To confirm** tab. You also get a "Task done: please confirm" alert.
2. Open the task and check the work and its **Completion Notes**.
3. Press **✓ Confirm & close**. Or press **↩ Send back** and write what still needs to be done; the person doing it is told.
4. For a team task, **Confirm & close** closes every copy that is waiting.

A task the giver marks Done themselves, or a task nobody gave (your own), closes straight away.$h$, array[]::text[], array['/staff/tasks']::text[], array['finish task', 'complete task', 'done', 'close task', 'confirm', 'send back', 'review', 'To confirm', 'Confirm & close']::text[], true, 22, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-status-meanings', 'en', 'task_howto', 'What each task status means', $h$# What each task status means

| On the Board | Status | Meaning | Who sets it |
|---|---|---|---|
| **To do** | pending | Given, not started | Every new task starts here |
| **Doing** | in progress | Being worked on | The person doing it |
| **Review** | review | The giver should look before it is finished | The person doing it (the giver is told) |
| **Done** + **Waiting for confirmation** | completed | Finished, waiting for the giver | The person doing it |
| **Done** + **🔒 Closed** | completed, confirmed | Checked and closed by the giver | The giver, CEO or Admin manager |
| (not on the board) | cancelled | Not needed any more | The giver or a manager |

**Blocked** is a flag on top of any status, with a reason. **Sent back** means the giver returned it to To do with what is still needed.$h$, array[]::text[], array['/staff/tasks']::text[], array['status', 'pending', 'in progress', 'review', 'completed', 'cancelled', 'to do', 'doing', 'done', 'closed']::text[], true, 23, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('task-delete-restore', 'en', 'task_howto', 'Deleting and bringing back a task', $h$# Deleting and bringing back a task

Only the CEO can delete tasks.
1. Open the task and press **Delete task**, or use the bin icon. To delete several at once, choose them first.
2. Deleted tasks can be brought back from **Recently deleted** for 30 days with **Restore**. The person it was given to is told.$h$, array['ceo']::text[], array['/staff/tasks']::text[], array['delete task', 'restore task', 'recently deleted', 'undo']::text[], false, 24, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-overview', 'en', 'workflow', 'The whole journey, from enquiry to service', $h$# The whole journey, from enquiry to service

Every customer's job moves through the CRM in one continuous line. Each step hands over to the next:

1. **Enquiry**: a new row on **Quotations** with status **New enquiry**. It comes from the website, from **Log phone enquiry**, or from sales staff.
2. **Quotation**: a manager gives out the three jobs. The quotation is prepared, approved by the CEO, shared with the customer and followed up until the customer accepts. See *Enquiry to job card*.
3. **Numbered job card**: a manager presses **Create numbered job card** on the accepted quotation. This creates the project with its job number and the cradle-to-grave milestones, on **Projects & Milestones**.
4. **Milestones**: the project's officer, the Project Manager and the managers update each milestone (status, planned and actual dates, note) from order confirmation to warranty registration. See *Numbered job card: milestones*.
5. **Field job cards**: each person who works on the site has a field job card under the project, on **Job Cards**. Materials issued, daily work logs, manpower, expenses and tests are recorded there. See *Field job card*.
6. **Closing**: the project can be set to **Completed** only when everything on the **Closing the job card** list is recorded. Closing the project also closes the team's field job cards.
7. **Service life**: first service, maintenance contract (**Service & AMC**) and end of life stay open after closing.

**Tasks** (on **My Tasks**) can be given at any step for any piece of work, linked to the project with **Link to project…**.$h$, array[]::text[], array[]::text[], array['process', 'flow', 'enquiry', 'quotation', 'job card', 'milestones', 'handover', 'workflow', 'செயல்முறை']::text[], true, 1, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-enquiry-to-job-card', 'en', 'workflow', 'Enquiry to job card (quotation stages)', $h$# Enquiry to job card (quotation stages)

Screen: **Quotations**. Each quotation shows its step at the top: **Site visit → Quotation → CEO approval → Shared with customer → Follow-up · hot / cold → Customer accepts → Numbered job card → Milestones**.

| Step | Status on screen | Who does it |
|---|---|---|
| 1 | **New enquiry** | Website, **Log phone enquiry**, or sales staff |
| 2 | **Sales review** / **Site details pending** | A manager (CEO, Admin manager, Sr / Jr Admin Manager) gives out the three jobs: **Site visit & customer meeting**, **Prepares the quotation**, **Follows up with the customer** |
| 3 | **Site visit scheduled** → **Site visit done** | Managers schedule it. The site-visit person or the preparer records the visit. |
| 4 | **Technical review** / **Draft** / **More info requested** | The person preparing the quotation edits it and submits it |
| 5 | **Waiting for CEO approval** | **CEO only**: approve, send back, or reject (**Rejected**) |
| 6 | **Approved — ready to share** | The preparer or the follow-up person shares it with the customer |
| 7 | **With customer** | Follow-ups, marking the lead **HOT** or **COLD**, then **accepted** or **lost** (**Lost / cancelled**) |
| 8 | **Accepted by customer** / **Advance pending** | — |
| 9 | **Job card created** | A manager presses **Create numbered job card** |

Rules the CRM checks:
- **Create numbered job card** works only when the customer has accepted **and** the quotation is marked **HOT**.
- Follow-ups are suggested 1, 3, 7, 14 and 30 days after sharing. HOT suggests the next contact tomorrow; COLD suggests in a week.
- After approval the preparer can **revise** the quotation. Managers can **reopen** a lost or rejected one.
- Deleting a wrong or duplicate quotation is for the CEO, or people the CEO gave "Quotations: edit & delete", and only while no job card exists.$h$, array[]::text[], array['/staff/quotations', '/staff/quotations/board', '/staff/quotations/new', '/staff/quotations/enquiry']::text[], array['quotation', 'enquiry', 'lead', 'site visit', 'CEO approval', 'hot', 'cold', 'follow-up', 'customer accepted', 'convert', 'மதிப்பீடு']::text[], true, 2, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-milestones', 'en', 'workflow', 'Numbered job card: the milestones', $h$# Numbered job card: the milestones

Screen: **Projects & Milestones** → open the project → **Cradle-to-grave milestones**.

Who can update: managers (CEO, Admin manager), the project's appointed officer and the Project Manager. Everyone else sees them read-only.

Each milestone has **Status**, **Planned**, **Actual** and **Note**. Status is one of **Not started**, **In progress**, **Done**, **Blocked** or **Not applicable**. A milestone past its planned date and not Done shows **OVERDUE**.

To update:
1. Change the **Status**, the **Planned** or **Actual** date, or the **Note** of each milestone.
2. Press **Save** at the bottom. It shows how many changes are waiting, e.g. **Save (3)**.
3. Any milestone that was not saved shows **Not saved:** with the reason.

The milestones, in order:

| Phase | Milestones |
|---|---|
| Order & approvals | Order confirmed, advance received · Detailed site survey & shadow analysis · Engineering design & BOM frozen · PM Surya Ghar application (subsidy jobs) · DISCOM feasibility / metering application |
| Procurement & installation | Materials ordered · Materials delivered at site · Mounting structure erected · Panels installed · Inverter, cabling, earthing & LA · Pre-commissioning tests |
| Grid connection | Work completion report & DISCOM inspection · Net meter installed & grid synchronised · Commissioning certificate issued |
| Subsidy | Subsidy claim submitted · Central subsidy credited · State subsidy claimed & credited |
| Handover | Final payment received · Handover to customer · Warranties registered |
| Service life | First maintenance visit · Maintenance contract running |
| End of life | Decommissioning / recycling |

**Not applicable** needs a reason in the **Note** before the project can be closed. Subsidy milestones on a non-subsidy job are the exception.$h$, array[]::text[], array['/staff/projects']::text[], array['milestone', 'project', 'numbered job card', 'job number', 'overdue', 'PM Surya Ghar', 'DISCOM', 'net meter', 'commissioning', 'subsidy', 'handover']::text[], true, 3, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into help_articles (slug, language, category, title, body_md, applies_to_roles, page_paths, keywords, always_in_prompt, sort_order, published)
values ('workflow-closing', 'en', 'workflow', 'Closing the job card (project)', $h$# Closing the job card (project)

On the project page, the **Closing the job card** box lists what is still needed. The **Project status** can be set to **Completed** only when the list is empty:

- **Customer name**, **Customer mobile number**, **Site address**, **System capacity (kWp)** and **Start date** are filled in.
- Every milestone is **Done**, or **Not applicable** with a reason in the note. **First maintenance visit**, **Maintenance contract running** and **Decommissioning / recycling** are not needed for closing.
- The **Commissioning checklist** is completed.
- No payment is still due on the payment schedule (each one paid or waived).

When the list is empty, set **Project status** to **Completed** and press **Save**. The team's field job cards close with it.$h$, array[]::text[], array['/staff/projects']::text[], array['close', 'completed', 'closure', 'handover', 'finish project', 'மூடு']::text[], false, 4, false)
on conflict (slug, language) do update set category = excluded.category, title = excluded.title, body_md = excluded.body_md,
  applies_to_roles = excluded.applies_to_roles, page_paths = excluded.page_paths, keywords = excluded.keywords,
  always_in_prompt = excluded.always_in_prompt, sort_order = excluded.sort_order;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('admin_manager', 'en', 'Admin manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Admin manager
How the CRM recognises this role: profiles.role = task_manager.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Gives tasks to anyone active and sees everyone's tasks. Can confirm and close any finished task.
- Sees every quotation, gives out the three quotation jobs, and creates the numbered job card.
- Updates every project's milestones; sees and moves every field job card; approves expenses.
- Writes a Daily Report and reviews the team's. First level of leave approval when no Sr Admin Manager is active.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('bdm', 'en', 'Business Development Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Business Development Manager
How the CRM recognises this role: allocation level bdm.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Gives tasks to the sales team (Sales Executive, BDE, Marketing, Telecaller …), to people the CEO ticked as "BDM's team", and to themselves.
- Sees every quotation, **Sales insights** and **Pipeline review**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('ceo', 'en', 'CEO', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: CEO
How the CRM recognises this role: profiles.role = admin (not Super Admin).
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Everything in the CRM, including the Admin menu, User Management, Business rules and Super Admin activity.
- The only one who approves, sends back or rejects quotations (**Waiting for CEO approval**).
- Deletes and restores tasks. Second level of leave approval.
- Reviews Daily Reports and Role Checklists, and decides who follows which role.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('field_crew', 'en', 'Site crew (technician, helper, electrician, installer, site engineer …)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Site crew (technician, helper, electrician, installer, site engineer …)
How the CRM recognises this role: designation matches technician, helper, electrician, wireman, installer, fitter, welder, plumber, site engineer or site supervisor.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks with a day, start and end time and a site; updates and finishes them.
- Records site work on their **field job card**: materials, **Add Daily Log**, manpower, expenses, tests and completion notes.
- Clocks in at each site. Does not write a Daily Report.
- Sees the projects they are on, but cannot change milestones unless they are the project's officer.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('intern', 'en', 'Intern', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Intern
How the CRM recognises this role: Intern ticked in User Management.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('jr_admin', 'en', 'Jr Admin Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Jr Admin Manager
How the CRM recognises this role: allocation level junior, or designation Jr Admin.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone except a Sr Admin Manager and sees everyone's tasks.
- Sees every quotation and gives out quotation work.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('office_assistant', 'en', 'Office Assistant', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Office Assistant
How the CRM recognises this role: designation office assistant / office admin / office executive.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('project_manager', 'en', 'Project Manager', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Project Manager
How the CRM recognises this role: allocation level project, or designation Project Manager.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone except a Sr Admin Manager (site crew, Jr Admin Managers, office staff and the rest), and can keep work for themselves.
- Works on every project like its officer: updates milestones and project details.
- Sees every field job card, moves it with **Next Stage →** and signs it off with **Close & Sign Off Job Card**. Expenses are approved by the CEO or Admin manager.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('sales_staff', 'en', 'Sales staff (Sales Executive, BDE, Marketing, Telecaller …)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Sales staff (Sales Executive, BDE, Marketing, Telecaller …)
How the CRM recognises this role: designation matches sales, business development, BDE, marketing, telecaller or customer relations.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Works on the quotations they are assigned to: preparing, follow-ups, HOT / COLD, sharing and marking accepted or lost.
- Sees the projects that came from their quotations.
- Receives tasks from the BDM and managers.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('sr_admin', 'en', 'Sr Admin Manager (Sr Admin cum Accounts Manager)', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Sr Admin Manager (Sr Admin cum Accounts Manager)
How the CRM recognises this role: allocation level senior, or designation Sr Admin / Senior Accounts.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
The duties and the daily / weekly / monthly checks are read live from **Role Checklist** (the CEO keeps them up to date there). Add only what is not in the checklist:
- <TO FILL or leave empty>

## What this role can do in the CRM
- Gives tasks to anyone in the organisation and sees everyone's tasks.
- Sees every quotation and gives out quotation work. Sees **Website chats**.
- First level of leave approval. Reviews Daily Reports.
- Writes a Daily Report and keeps the **Role Checklist**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, true, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('staff', 'en', 'Staff', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Staff
How the CRM recognises this role: every other employee.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Receives tasks; updates and finishes them.
- Sees the quotations, projects and job cards they are part of.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

insert into role_guides (role_key, language, title, summary, body_md, use_role_items, published)
values ('super_admin', 'en', 'Super Admin', $h$<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>$h$, $h$# Role: Super Admin
How the CRM recognises this role: role = admin with Super Admin ticked.
Reports to: <TO FILL>
Works closely with: <TO FILL>
Ask when stuck: <TO FILL>

## Summary
<TO FILL: 3–6 lines that other roles see, e.g. what to ask this person about.>

## Purpose of this role
<TO FILL: one or two sentences>

## Responsibilities
1. <TO FILL>
2. <TO FILL>

## What this role can do in the CRM
- Every CEO power, except that a Super Admin cannot change the CEO.
- Every change a Super Admin makes is listed for the CEO in **Super Admin activity**.

## Daily routine in the CRM
| When | What to do | Screen |
|---|---|---|
| Start of day | <TO FILL> | |
| During the day | <TO FILL> | |
| End of day | <TO FILL> | |

## Hand-offs
| Hand over to | When | What must be complete first |
|---|---|---|
| <TO FILL> | | |

## Common mistakes to avoid
- <TO FILL>$h$, false, false)
on conflict (role_key, language) do update set title = excluded.title, summary = excluded.summary, body_md = excluded.body_md,
  use_role_items = excluded.use_role_items, published = false;

commit;

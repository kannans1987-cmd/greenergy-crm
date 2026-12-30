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
  role_key       text not null check (role_key in ('ceo', 'super_admin', 'admin_manager', 'sr_admin', 'jr_admin', 'project_manager', 'accounts_manager',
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

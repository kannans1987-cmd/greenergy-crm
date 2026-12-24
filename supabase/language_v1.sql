-- ═══════════════════════════════════════════════════════════════
-- language_v1.sql
-- English / Tamil in the staff portal: each person's choice is saved on their profile so it follows
-- them to every phone and computer. Everyone can change their own (the "Own profile update" policy);
-- it is not an access right, so profile_guard() leaves it alone. Null = not chosen yet (English).
-- Safe to run more than once.
-- ═══════════════════════════════════════════════════════════════

alter table profiles add column if not exists language text;
alter table profiles drop constraint if exists profiles_language_check;
alter table profiles add constraint profiles_language_check check (language is null or language in ('en', 'ta'));

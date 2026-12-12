-- Task for several people at once (12 Dec 2026)
-- "Assign to" can now take several people: one copy of the task is made for each person, so each moves their own
-- card (To do → Doing → Review → Done), gets their own alert and counts in their own WIP limit.
-- The copies share tasks.group_id, so the screen can show "Also given to …".
-- The person doing a task cannot change group_id (task_allocation_guard allows only progress and notes).
-- Safe to run more than once.

alter table tasks add column if not exists group_id uuid;
create index if not exists tasks_group_id on tasks (group_id) where group_id is not null;

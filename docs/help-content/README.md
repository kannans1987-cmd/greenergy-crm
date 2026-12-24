# Help content for the Greenergy Guide

These Markdown files are the Guide's help content. Edit them in VS Code, then turn them into SQL:

```
node docs/help-content/build-sql.mjs
```

This writes `supabase/chatbot/010_help_seed.sql`. Run it in the Supabase SQL editor. Every article arrives **unpublished**. After reading it in the table editor, set `published = true` yourself.

## How a file is laid out

A file can hold one or more articles. Each one starts with a header comment:

```
<!-- article
slug: task-create-assign            (unique name, lower-case, dashes)
category: task_howto                (workflow, job_card, task_howto, screen_guide, faq, glossary, policy)
title: How to create and assign a task
roles: ceo, admin_manager, sr_admin (who it is for; leave it out for everyone)
pages: /staff/tasks                 (the CRM pages it explains)
keywords: task, assign, new task    (extra search words, Tamil is fine)
always: true                        (the Guide always has it in front of it; keep these few and short)
-->
```

Role guides start with `<!-- role ... -->` and the keys `role_key`, `title` and `use_role_items`. The text under `## Summary` is what other roles see.

## Rules

- Use only what the CRM really does. Write `<TO FILL>` where you or HR still have to decide. Anything containing `<TO FILL>` must stay unpublished.
- Write button, field and status names exactly as the screen shows them, in **bold**.
- Use numbered steps, one action per step.
- In Tamil mode the Guide gives the Tamil label the person sees, with the English in brackets. It looks the Tamil up in the portal's own dictionary, so the articles stay in English.

## Files

| File | What it holds |
|---|---|
| `workflow.md` | The whole journey: enquiry → quotation → numbered job card → milestones → field job cards → closing |
| `job-cards.md` | The numbered job card (project page) and the field job card, field by field |
| `tasks.md` | Creating, assigning, daily updates, finishing, confirm & close, status meanings |
| `daily-work.md` | Attendance, Daily Report, Role Checklist, Leave |
| `screens.md` | One short guide per menu item |
| `glossary.md` | Terms in English and Tamil |
| `roles/*.md` | One role guide per role |

// Greenergy Guide: read-only lookups (plan §8.3, Option A). Every query runs with the person's own session,
// so RLS gives the Guide exactly what the portal gives that person. Only select; no phone, address or money.
// Text typed by people (titles, notes, reasons) is wrapped in <record> so the model treats it as data.
import type { SupabaseClient } from '@supabase/supabase-js'
import type Anthropic from '@anthropic-ai/sdk'

export const GUIDE_TOOLS: Anthropic.Tool[] = [
  {
    name: 'my_tasks',
    description: "The user's open tasks (To do, Doing, Review, blocked), their finished tasks still waiting for the giver to confirm, and tasks the user gave that are waiting for the user to confirm and close. Use for \"what are my tasks today\", \"what is overdue\", \"what is waiting for me\".",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'find_task',
    description: 'Find tasks the user can see by words in the title. Returns up to 5 with status, dates, who gave it, who is doing it, notes and any send-back reason.',
    input_schema: { type: 'object', properties: { words: { type: 'string', description: 'Words from the task title' } }, required: ['words'], additionalProperties: false },
  },
  {
    name: 'person_work',
    description: "Another staff member's work, found by part of their name: their open tasks (with what is overdue or blocked), finished tasks waiting for confirmation, and their field job cards. Shows only what the user may see in the portal (managers see everyone's; others mostly only tasks they gave). If several people match, it lists them so you can ask which one.",
    input_schema: { type: 'object', properties: { name: { type: 'string', description: 'Part of the person\'s name, e.g. "Selvam"' } }, required: ['name'], additionalProperties: false },
  },
  {
    name: 'my_job_cards',
    description: "The user's own field job cards (one per person per project): stage 1–9, status, project and when it was last updated.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'project_summary',
    description: 'One project (numbered job card) the user can see, by its job number or project number: status, size, dates and every milestone with planned / actual date and whether it is overdue.',
    input_schema: { type: 'object', properties: { number: { type: 'string', description: 'Job number or project number, e.g. as shown on the project page' } }, required: ['number'], additionalProperties: false },
  },
]

const JOB_STAGES = ['', 'Approved', 'Generated', 'Materials', 'Install', 'Manpower', 'Expenses', 'Testing', 'Completion', 'Closed']
const TASK_STATUS: Record<string, string> = { pending: 'To do', in_progress: 'Doing', review: 'Review', completed: 'Done', cancelled: 'Cancelled' }
const MILESTONE_STATUS: Record<string, string> = { pending: 'Not started', in_progress: 'In progress', completed: 'Done', blocked: 'Blocked', skipped: 'Not applicable' }

const rec = (s: unknown) => (s === null || s === undefined || s === '' ? '' : `<record>${String(s).replace(/[<>]/g, ' ').slice(0, 400)}</record>`)
const val = (s: unknown) => (s === null || s === undefined || s === '' ? '-' : String(s))
const NOT_FOUND = 'Not found, or this person does not have access to it.'

interface TaskRow {
  id: string; title: string; description?: string | null; status: string; priority: string | null; due_date: string | null; due_time: string | null
  start_time?: string | null; end_time?: string | null; site?: string | null
  blocked: boolean | null; blocked_reason: string | null; assigned_to: string | null; assigned_by: string | null; project_id: string | null
  completion_notes?: string | null; returned_reason: string | null; confirmed_at?: string | null
}

async function names(supabase: SupabaseClient, ids: (string | null)[]) {
  const list = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (!list.length) return new Map<string, string>()
  const { data } = await supabase.from('profiles').select('id, full_name').in('id', list)
  return new Map((data ?? []).map((p: { id: string; full_name: string }) => [p.id, p.full_name]))
}
async function projects(supabase: SupabaseClient, ids: (string | null)[]) {
  const list = Array.from(new Set(ids.filter((x): x is string => !!x)))
  if (!list.length) return new Map<string, string>()
  const { data } = await supabase.from('projects').select('id, job_number, project_number, name').in('id', list)
  return new Map((data ?? []).map((p: { id: string; job_number: string | null; project_number: string | null; name: string }) =>
    [p.id, `${p.job_number ?? p.project_number ?? ''} ${rec(p.name)}`.trim()]))
}

function taskLine(t: TaskRow, who: Map<string, string>, proj: Map<string, string>, me: string) {
  const status = t.status === 'completed' ? (t.confirmed_at ? 'Done, confirmed and closed' : 'Done, waiting for the giver to confirm') : TASK_STATUS[t.status] ?? t.status
  const bits = [
    `- ${rec(t.title)}`, `status: ${status}${t.blocked ? ` (BLOCKED: ${rec(t.blocked_reason)})` : ''}`,
    `priority: ${val(t.priority)}`, `due: ${val(t.due_date)}${t.due_time ? ' ' + t.due_time.slice(0, 5) : ''}`,
  ]
  if (t.start_time || t.end_time) bits.push(`time: ${val(t.start_time?.slice(0, 5))}–${val(t.end_time?.slice(0, 5))}`)
  if (t.site) bits.push(`site: ${rec(t.site)}`)
  if (t.project_id) bits.push(`project: ${proj.get(t.project_id) ?? '-'}`)
  bits.push(`given by: ${t.assigned_by === me ? 'you' : rec(who.get(t.assigned_by ?? '') ?? '-')}`)
  bits.push(`doing it: ${t.assigned_to === me ? 'you' : rec(who.get(t.assigned_to ?? '') ?? '-')}`)
  if (t.returned_reason && t.status !== 'completed') bits.push(`sent back: ${rec(t.returned_reason)}`)
  return bits.join(' · ')
}

async function jobCards(supabase: SupabaseClient, person: string, none: string) {
  const { data, error } = await supabase.from('job_cards')
    .select('id, job_card_number, project_id, role_in_project, current_stage, status, start_date, end_date, updated_at')
    .eq('employee_id', person).order('updated_at', { ascending: false }).limit(20)
  if (error) return 'Could not read job cards right now.'
  const rows = (data ?? []) as { id: string; job_card_number: string | null; project_id: string | null; role_in_project: string | null; current_stage: number | null; status: string | null; start_date: string | null; end_date: string | null; updated_at: string }[]
  if (!rows.length) return none
  const proj = await projects(supabase, rows.map(r => r.project_id))
  return rows.map(r => `- ${val(r.job_card_number)} · project: ${proj.get(r.project_id ?? '') ?? '-'} · stage ${val(r.current_stage)} ${JOB_STAGES[r.current_stage ?? 0] ?? ''} · status: ${val(r.status)} · role: ${rec(r.role_in_project)} · last updated: ${r.updated_at.slice(0, 10)}`).join('\n')
}

const TASK_COLS ='id, title, status, priority, due_date, due_time, start_time, end_time, site, blocked, blocked_reason, assigned_to, assigned_by, project_id, returned_reason, confirmed_at'

export async function runGuideTool(supabase: SupabaseClient, me: string, name: string, input: Record<string, unknown>, today: string): Promise<string> {
  if (name === 'my_tasks') {
    const [open, waiting] = await Promise.all([
      supabase.from('tasks').select(TASK_COLS).eq('assigned_to', me).in('status', ['pending', 'in_progress', 'review'])
        .order('due_date', { ascending: true, nullsFirst: false }).limit(40),
      supabase.from('tasks').select(TASK_COLS).eq('status', 'completed').is('confirmed_at', null)
        .or(`assigned_to.eq.${me},assigned_by.eq.${me}`).order('updated_at', { ascending: false }).limit(30),
    ])
    if (open.error || waiting.error) return 'Could not read tasks right now.'
    const all = [...(open.data ?? []), ...(waiting.data ?? [])] as TaskRow[]
    const [who, proj] = await Promise.all([names(supabase, all.flatMap(t => [t.assigned_by, t.assigned_to])), projects(supabase, all.map(t => t.project_id))])
    const mine = (open.data ?? []) as TaskRow[]
    const waitMe = ((waiting.data ?? []) as TaskRow[]).filter(t => t.assigned_by === me && t.assigned_to !== me)
    const waitGiver = ((waiting.data ?? []) as TaskRow[]).filter(t => t.assigned_to === me)
    const overdue = mine.filter(t => t.due_date && t.due_date < today).length
    return [
      `Today is ${today}. Open tasks for you: ${mine.length} (${overdue} past their due date).`,
      ...mine.map(t => taskLine(t, who, proj, me)),
      `\nFinished by you, waiting for the giver to confirm: ${waitGiver.length}`,
      ...waitGiver.map(t => taskLine(t, who, proj, me)),
      `\nFinished by others, waiting for YOU to confirm & close (My Tasks → To confirm): ${waitMe.length}`,
      ...waitMe.map(t => taskLine(t, who, proj, me)),
    ].join('\n')
  }

  if (name === 'find_task') {
    const words = String(input.words ?? '').replace(/[%_,()*\\]/g, ' ').trim().slice(0, 80)
    if (words.length < 2) return 'Say a few words from the task title.'
    const { data, error } = await supabase.from('tasks').select(`${TASK_COLS}, description, completion_notes`)
      .ilike('title', `%${words}%`).neq('status', 'cancelled').order('updated_at', { ascending: false }).limit(5)
    if (error) return 'Could not read tasks right now.'
    const rows = (data ?? []) as TaskRow[]
    if (!rows.length) return NOT_FOUND
    const [who, proj] = await Promise.all([names(supabase, rows.flatMap(t => [t.assigned_by, t.assigned_to])), projects(supabase, rows.map(t => t.project_id))])
    return rows.map(t => [taskLine(t, who, proj, me),
      t.description ? `  details: ${rec(t.description)}` : '', t.completion_notes ? `  completion notes: ${rec(t.completion_notes)}` : '']
      .filter(Boolean).join('\n')).join('\n')
  }

  if (name === 'my_job_cards') return jobCards(supabase, me, 'You have no field job cards.')

  if (name === 'person_work') {
    const q = String(input.name ?? '').replace(/[%_,()*\\]/g, ' ').trim().slice(0, 60)
    if (q.length < 2) return 'Say part of the person\'s name.'
    const { data: people, error } = await supabase.from('profiles').select('id, full_name, designation')
      .eq('status', 'active').ilike('full_name', `%${q}%`).order('full_name').limit(6)
    if (error) return 'Could not read staff right now.'
    const matches = (people ?? []) as { id: string; full_name: string; designation: string | null }[]
    // Asking about someone else: leave the user out when another person also matches ("Selvam" → not Kannan Selvam)
    const others = matches.filter(p => p.id !== me)
    const found = others.length ? others : matches
    if (!found.length) return `No active staff member found whose name contains ${rec(q)}.`
    if (found.length > 1) return `Several people match ${rec(q)}. Ask the user which one they mean:\n${found.map(p => `- ${rec(p.full_name)}${p.designation ? ` (${rec(p.designation)})` : ''}`).join('\n')}`
    const p = found[0]
    if (p.id === me) return 'That is the user themselves: use my_tasks and my_job_cards instead.'
    const [open, waiting] = await Promise.all([
      supabase.from('tasks').select(TASK_COLS).eq('assigned_to', p.id).in('status', ['pending', 'in_progress', 'review'])
        .order('due_date', { ascending: true, nullsFirst: false }).limit(40),
      supabase.from('tasks').select(TASK_COLS).eq('assigned_to', p.id).eq('status', 'completed').is('confirmed_at', null)
        .order('updated_at', { ascending: false }).limit(20),
    ])
    if (open.error || waiting.error) return 'Could not read tasks right now.'
    const tasks = [...(open.data ?? []), ...(waiting.data ?? [])] as TaskRow[]
    const [who, proj] = await Promise.all([names(supabase, tasks.flatMap(t => [t.assigned_by, t.assigned_to])), projects(supabase, tasks.map(t => t.project_id))])
    const mine = (open.data ?? []) as TaskRow[]
    const overdue = mine.filter(t => t.due_date && t.due_date < today).length
    const blocked = mine.filter(t => t.blocked).length
    return [
      `${rec(p.full_name)}${p.designation ? ` (${rec(p.designation)})` : ''}. Today is ${today}. Only tasks the user is allowed to see are counted.`,
      `Open tasks: ${mine.length} (${overdue} past their due date, ${blocked} blocked).`,
      ...mine.map(t => taskLine(t, who, proj, me)),
      `\nFinished, waiting for the giver to confirm: ${(waiting.data ?? []).length}`,
      ...((waiting.data ?? []) as TaskRow[]).map(t => taskLine(t, who, proj, me)),
      `\nField job cards:`,
      await jobCards(supabase, p.id, 'None that the user can see.'),
    ].join('\n')
  }

  if (name === 'project_summary') {
    const n = String(input.number ?? '').replace(/[^A-Za-z0-9/_-]/g, '').slice(0, 40)
    if (!n) return 'Give the job number or project number.'
    const { data: p, error } = await supabase.from('projects')
      .select('id, job_number, project_number, name, project_type, capacity_kwp, status, start_date, target_commissioning, expected_completion, actual_completion')
      .or(`job_number.ilike.${n},project_number.ilike.${n}`).limit(1).maybeSingle()
    if (error || !p) return NOT_FOUND
    const { data: ms } = await supabase.from('project_stage_history')
      .select('stage_name, phase, status, planned_date, actual_date, responsible_name, sort_order').eq('project_id', p.id).order('sort_order')
    const lines = ((ms ?? []) as { stage_name: string; phase: string | null; status: string; planned_date: string | null; actual_date: string | null; responsible_name: string | null }[])
      .map(m => {
        const late = m.planned_date && m.planned_date < today && !['completed', 'skipped'].includes(m.status)
        return `- ${m.stage_name}${m.phase ? ` (${m.phase})` : ''}: ${MILESTONE_STATUS[m.status] ?? m.status} · planned ${val(m.planned_date)} · actual ${val(m.actual_date)}${m.responsible_name ? ` · responsible ${rec(m.responsible_name)}` : ''}${late ? ' · OVERDUE' : ''}`
      })
    return [
      `Project ${val(p.job_number ?? p.project_number)}: ${rec(p.name)} · type ${val(p.project_type)} · ${val(p.capacity_kwp)} kWp · status ${val(p.status)}`,
      `start ${val(p.start_date)} · target commissioning ${val(p.target_commissioning)} · expected completion ${val(p.expected_completion)} · actual completion ${val(p.actual_completion)}`,
      `Milestones (today is ${today}):`, ...lines,
    ].join('\n')
  }

  return 'Unknown tool.'
}

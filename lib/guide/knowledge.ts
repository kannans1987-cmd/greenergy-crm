// Greenergy Guide: the help content for the prompt (supabase/chatbot/001_help_tables.sql, role_items).
// Read with the person's own session, so RLS decides: staff get published rows; the CEO / Super Admin also get
// drafts, so they can try the Guide before anything is published.
import type { SupabaseClient } from '@supabase/supabase-js'
import { TA } from '@/lib/i18n/ta'
import { GUIDE_ROLE_TITLE, KEY_ROLES, type GuideRole } from './role'

interface Article { slug: string; category: string; title: string; body_md: string; applies_to_roles: string[]; page_paths: string[]; published: boolean; updated_at: string }
interface RoleGuide { role_key: string; title: string; summary: string; body_md: string; use_role_items: boolean; published: boolean }
interface RoleItem { kind: string | null; title: string; proof: string | null; reviewer: string | null; frequency: string | null; due_day: number | null }

export interface Knowledge { core: string; guides: RoleGuide[]; labels: string[]; articles: number; drafts: number }

const TTL_MS = 5 * 60 * 1000   // an edited article reaches the Guide within 5 minutes, without a deploy
const cache = new Map<string, { at: number; value: Knowledge }>()

const attr = (s: string) => s.replace(/[<>"&]/g, '')
const day = (iso: string) => iso.slice(0, 10)

/** The shared part of the prompt: every help article and every role's summary. Same text for everyone who can see the same rows. */
export async function loadKnowledge(supabase: SupabaseClient, seesDrafts: boolean): Promise<Knowledge> {
  const key = seesDrafts ? 'drafts' : 'published'
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value

  const [{ data: arts, error: e1 }, { data: guides, error: e2 }] = await Promise.all([
    supabase.from('help_articles').select('slug, category, title, body_md, applies_to_roles, page_paths, published, updated_at')
      .eq('language', 'en').order('sort_order').order('slug'),
    supabase.from('role_guides').select('role_key, title, summary, body_md, use_role_items, published')
      .eq('language', 'en').order('role_key'),
  ])
  if (e1 || e2) throw new Error('help content missing')   // 001_help_tables.sql not run yet
  const articles = (arts ?? []) as Article[]
  const roleGuides = (guides ?? []) as RoleGuide[]

  const parts = articles.map(a => {
    const meta = [`slug="${attr(a.slug)}"`, `title="${attr(a.title)}"`, `category="${a.category}"`, `updated="${day(a.updated_at)}"`]
    if (a.page_paths.length) meta.push(`pages="${attr(a.page_paths.join(', '))}"`)
    if (a.applies_to_roles.length) meta.push(`for_roles="${attr(a.applies_to_roles.join(', '))}"`)
    if (!a.published) meta.push('draft="true"')
    return `<article ${meta.join(' ')}>\n${a.body_md}\n</article>`
  })
  const summaries = roleGuides.map(g => `<role key="${g.role_key}" title="${attr(g.title)}">\n${g.summary}\n</role>`)
  const core = `<help_articles>\n${parts.join('\n\n')}\n</help_articles>\n\n<role_summaries>\n${summaries.join('\n')}\n</role_summaries>`

  // Bold labels in the help text that the Tamil portal translates, e.g. "Assign Task" → "Task ஒதுக்கு"
  const labels = Array.from(new Set(Array.from(core.matchAll(/\*\*([^*\n]{2,60})\*\*/g), m => m[1].trim())))
    .filter(l => TA[l] !== undefined && TA[l] !== l).sort()

  const value = { core, guides: roleGuides, labels, articles: articles.length, drafts: articles.filter(a => !a.published).length }
  cache.set(key, { at: Date.now(), value })
  return value
}

/** The person's own part: their role guide, their live Role Checklist duties, and the Tamil labels when in Tamil. */
export async function personalBlock(supabase: SupabaseClient, k: Knowledge, role: GuideRole, lang: 'en' | 'ta') {
  const guide = k.guides.find(g => g.role_key === role)
  const out: string[] = [
    guide ? `<my_role_guide>\n${guide.body_md}\n</my_role_guide>` : '<my_role_guide>Not written yet.</my_role_guide>',
  ]
  if (KEY_ROLES.includes(role) && (guide?.use_role_items ?? true)) {
    const { data } = await supabase.from('role_items').select('kind, title, proof, reviewer, frequency, due_day')
      .eq('role_key', role).eq('active', true).order('sort')
    const items = (data ?? []) as RoleItem[]
    if (items.length) {
      const rows = items.map(i => `| ${[i.frequency ?? '', i.kind ?? '', i.title, i.proof ?? '', i.reviewer ?? ''].map(c => String(c).replace(/\|/g, '/').replace(/\n/g, ' ')).join(' | ')} |`)
      out.push(`<my_role_checklist note="The official duties for ${GUIDE_ROLE_TITLE[role]}, kept by the CEO on the Role Checklist screen">\n| How often | Kind | Duty | Proof | Checked by |\n|---|---|---|---|---|\n${rows.join('\n')}\n</my_role_checklist>`)
    }
  }
  if (lang === 'ta' && k.labels.length) {
    out.push(`<tamil_labels>\n${k.labels.map(l => `${l} = ${TA[l]}`).join('\n')}\n</tamil_labels>`)
  }
  return out.join('\n\n')
}

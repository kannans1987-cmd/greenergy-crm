'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { MessageCircleQuestion, X, Send, RotateCcw, ThumbsUp, ThumbsDown, Loader2 } from 'lucide-react'
import { useI18n } from '@/lib/i18n'
import GuideMarkdown from './GuideMarkdown'

// Greenergy Guide (docs/crm-chatbot-plan.md §10): the Help / உதவி button on every staff page.
// Shown only when /api/chat/whoami says the Guide is on for this person (pilot list in Vercel).
// The conversation lives in this tab only; the last 10 turns go with each question.

interface Msg { role: 'user' | 'assistant'; text: string; id?: number | null; status?: string; error?: boolean; rated?: 1 | -1 }
interface Who { enabled: boolean; name?: string; role?: string }

const MAX = 2000
const TOOL_LABEL: Record<string, string> = {
  my_tasks: 'Looking at your tasks…', find_task: 'Finding the task…',
  my_job_cards: 'Looking at your job cards…', project_summary: 'Looking at the project…', person_work: 'Looking at their work…',
}
const CHIPS = ['What is my role and daily routine?', 'What are my open tasks today?', 'How do I update a job card?', 'How do I close a finished task?', 'How do I use this page?']
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : null)

export default function GuideWidget() {
  const { t, lang } = useI18n()
  const pathname = usePathname()
  const [who, setWho] = useState<Who | null>(null)
  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [tool, setTool] = useState<string | null>(null)
  const [commentFor, setCommentFor] = useState<number | null>(null)
  const [comment, setComment] = useState('')
  const conversation = useRef<string | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let live = true
    fetch('/api/chat/whoami', { cache: 'no-store' }).then(r => r.json()).then((w: Who) => { if (live) setWho(w) }).catch(() => {})
    return () => { live = false }
  }, [])

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }) }, [msgs, tool])
  useEffect(() => { if (open) setTimeout(() => box.current?.focus(), 50) }, [open])

  const close = useCallback(() => { setOpen(false); setTimeout(() => button.current?.focus(), 0) }, [])

  const ask = useCallback(async (question: string) => {
    const q = question.trim()
    if (!q || busy) return
    if (!conversation.current) conversation.current = newId()
    const history = msgs.filter(m => !m.error && m.text).map(m => ({ role: m.role, text: m.text }))
    setMsgs(m => [...m, { role: 'user', text: q }, { role: 'assistant', text: '' }])
    setInput(''); setBusy(true); setTool(null)
    const patch = (fn: (m: Msg) => Msg) => setMsgs(list => list.map((m, i) => (i === list.length - 1 ? fn(m) : m)))
    try {
      const res = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: q, history, conversation_id: conversation.current, page_path: pathname, lang }),
      })
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({})) as { error?: string }
        patch(m => ({ ...m, text: t(err.error ?? "Couldn't reach the assistant. Please try again."), error: true }))
        return
      }
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = '', finished = false
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const lines = buf.split('\n'); buf = lines.pop() ?? ''
        for (const line of lines) {
          if (!line.trim()) continue
          let ev: { t: string; d?: string; name?: string; id?: number | null; status?: string; msg?: string }
          try { ev = JSON.parse(line) } catch { continue }
          if (ev.t === 'text') { setTool(null); patch(m => ({ ...m, text: m.text + (ev.d ?? '') })) }
          else if (ev.t === 'tool') setTool(ev.name ?? null)
          else if (ev.t === 'done') { finished = true; patch(m => ({ ...m, id: ev.id ?? null, status: ev.status })) }
          else if (ev.t === 'error') { finished = true; patch(m => ({ ...m, text: (m.text ? m.text + '\n\n' : '') + t(ev.msg ?? "Couldn't reach the assistant. Please try again."), error: !m.text })) }
        }
      }
      // The connection closed before the answer finished (e.g. the server ran out of time)
      if (!finished) patch(m => ({ ...m, text: (m.text ? m.text + '\n\n' : '') + t('The answer stopped before it finished. Please try again, or ask a shorter question.'), error: !m.text }))
    } catch {
      patch(m => ({ ...m, text: t("Couldn't reach the assistant. Please try again."), error: true }))
    } finally {
      setBusy(false); setTool(null)
    }
  }, [busy, msgs, pathname, lang, t])

  const rate = useCallback(async (id: number, rating: 1 | -1, note?: string) => {
    setMsgs(list => list.map(m => (m.id === id ? { ...m, rated: rating } : m)))
    await fetch('/api/chat/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, rating, comment: note ?? null }) }).catch(() => {})
  }, [])

  const newChat = () => { setMsgs([]); conversation.current = null; setCommentFor(null); box.current?.focus() }

  // Keep Tab inside the panel while it is open
  const onPanelKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return }
    if (e.key !== 'Tab' || !panel.current) return
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not([disabled]), textarea, input, a[href]'))
    if (!items.length) return
    const first = items[0], last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }

  if (!who?.enabled || pathname?.startsWith('/staff/login')) return null

  return (
    <>
      {!open && (
        <button ref={button} type="button" onClick={() => setOpen(true)} aria-label={t('Help')} title={t('Help')}
          className="fixed right-3 bottom-[calc(6.5rem+env(safe-area-inset-bottom))] lg:bottom-12 z-30 print:hidden inline-flex items-center gap-1.5 rounded-full bg-emerald-600 px-3.5 py-2.5 text-sm font-semibold text-white shadow-lg shadow-emerald-900/20 hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:ring-offset-2">
          <MessageCircleQuestion size={18} aria-hidden />
          <span>{lang === 'ta' ? 'உதவி' : 'Help'}</span>
        </button>
      )}

      {open && (
        <div ref={panel} role="dialog" aria-modal="true" aria-label="Greenergy Guide" onKeyDown={onPanelKey}
          style={{ fontFamily: 'inherit, "Noto Sans Tamil", "Nirmala UI", "Latha", sans-serif' }}
          className="fixed z-50 print:hidden flex flex-col bg-white shadow-2xl border border-slate-200 inset-x-0 bottom-0 top-[8vh] rounded-t-2xl lg:inset-auto lg:right-4 lg:bottom-4 lg:top-auto lg:w-[380px] lg:h-[min(620px,calc(100vh-2rem))] lg:rounded-2xl">
          <div className="flex items-start gap-2 border-b border-slate-100 px-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">Greenergy Guide</p>
              <p className="truncate text-xs text-slate-500">{who.name} · {t(who.role ?? '')}</p>
            </div>
            <button type="button" onClick={newChat} disabled={busy || !msgs.length} title={t('New chat')} aria-label={t('New chat')}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-40"><RotateCcw size={16} /></button>
            <button type="button" onClick={close} title={t('Close')} aria-label={t('Close')}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><X size={18} /></button>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-3 text-sm text-slate-700" aria-live="polite">
            {!msgs.length && (
              <div>
                <p className="mb-1">வணக்கம்! Hello, {who.name?.split(' ')[0]}.</p>
                <p className="mb-3 text-slate-500">{t('Ask me how to do something in the CRM, or about your own tasks and job cards.')}</p>
                <div className="flex flex-wrap gap-2">
                  {CHIPS.map(c => (
                    <button key={c} type="button" onClick={() => ask(t(c))}
                      className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-left text-xs text-emerald-800 hover:bg-emerald-100">{t(c)}</button>
                  ))}
                </div>
              </div>
            )}
            {msgs.map((m, i) => (
              <div key={i} className={`mb-3 flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div className={m.role === 'user'
                  ? 'max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-emerald-600 px-3 py-2 text-white'
                  : `max-w-[92%] rounded-2xl rounded-bl-sm px-3 py-2 ${m.error ? 'bg-rose-50 text-rose-700' : 'bg-slate-50'}`}>
                  {m.role === 'user' ? m.text : m.text ? <GuideMarkdown text={m.text} /> : (
                    <span className="inline-flex items-center gap-2 text-slate-500"><Loader2 size={14} className="animate-spin" />{t(tool ? TOOL_LABEL[tool] ?? 'Thinking…' : 'Thinking…')}</span>
                  )}
                  {m.role === 'assistant' && m.id && !busy && (
                    <div className="mt-2 flex items-center gap-1 text-slate-400">
                      <button type="button" aria-label={t('Helpful')} title={t('Helpful')} onClick={() => rate(m.id!, 1)}
                        className={`rounded p-1 hover:bg-slate-200 ${m.rated === 1 ? 'text-emerald-600' : ''}`}><ThumbsUp size={14} /></button>
                      <button type="button" aria-label={t('Not helpful')} title={t('Not helpful')} onClick={() => { rate(m.id!, -1); setCommentFor(m.id!); setComment('') }}
                        className={`rounded p-1 hover:bg-slate-200 ${m.rated === -1 ? 'text-rose-600' : ''}`}><ThumbsDown size={14} /></button>
                    </div>
                  )}
                  {commentFor !== null && m.id === commentFor && (
                    <form className="mt-1 flex gap-1" onSubmit={e => { e.preventDefault(); rate(commentFor, -1, comment); setCommentFor(null) }}>
                      <input data-autorefresh-ignore value={comment} onChange={e => setComment(e.target.value)} maxLength={500} autoFocus
                        placeholder={t('What was wrong? (optional)')} className="min-w-0 flex-1 rounded border border-slate-200 bg-white px-2 py-1 text-xs" />
                      <button type="submit" className="rounded bg-slate-700 px-2 text-xs text-white">{t('Send')}</button>
                    </form>
                  )}
                </div>
              </div>
            ))}
            <div ref={end} />
          </div>

          <form className="border-t border-slate-100 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] lg:pb-2" onSubmit={e => { e.preventDefault(); ask(input) }}>
            <div className="flex items-end gap-2">
              <textarea ref={box} data-autorefresh-ignore value={input} rows={2} maxLength={MAX}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(input) } }}
                placeholder={t('Type your question…')} aria-label={t('Type your question…')}
                className="min-h-[2.5rem] max-h-32 flex-1 resize-none rounded-xl border border-slate-200 px-3 py-2 text-sm focus:border-emerald-400 focus:outline-none focus:ring-1 focus:ring-emerald-400" />
              <button type="submit" disabled={busy || !input.trim()} aria-label={t('Send')} title={t('Send')}
                className="mb-0.5 rounded-xl bg-emerald-600 p-2.5 text-white hover:bg-emerald-700 disabled:opacity-40">
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}
              </button>
            </div>
            <div className="mt-1 flex justify-between gap-2 text-[10.5px] text-slate-400">
              <span>{t("Guide answers from Greenergy's help notes. It can't change CRM data. Questions are saved to improve it.")}</span>
              <span className="shrink-0">{input.length}/{MAX}</span>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

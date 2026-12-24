'use client'

// Forecast box on a quotation (supabase/pipeline_forecast_v1.sql): value before GST, stage win chance,
// weighted value and the expected close date. Moving the date later counts as a slip.
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { CalendarClock, Pencil, X, Loader2 } from 'lucide-react'
import { STAGE_LABEL, lakh, shortDate } from '@/lib/pipeline'
import { useAutoRefresh } from '@/lib/auto-refresh'
import { useI18n } from '@/lib/i18n'

interface F {
  stage: string; value: number; estimated: boolean; default_prob: number | null; override: number | null; override_note: string | null
  prob: number; weighted: number; expected_close_date: string | null; slips: number
  updated_at: string | null; updated_by_name: string | null; open: boolean; can_edit: boolean
}
const today = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)

export default function DealForecast({ quotationId, status }: { quotationId: string; status: string }) {
  const { t } = useI18n()
  const supabase = createClient()
  const [f, setF] = useState<F | null>(null)
  const [edit, setEdit] = useState(false)
  const [form, setForm] = useState({ close: '', custom: false, prob: '', note: '' })
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('deal_forecast', { p_quotation: quotationId })
    if (!error && data) setF(data as F)
  }, [quotationId])
  useEffect(() => { load() }, [load, status])
  useAutoRefresh(load)
  if (!f || !f.open) return null

  const save = async () => {
    setErr(''); setBusy(true)
    const { error } = await supabase.rpc('set_deal_forecast', {
      p_quotation: quotationId, p_close: form.close || null,
      p_prob: form.custom && form.prob !== '' ? Number(form.prob) : null, p_note: form.note,
    })
    setBusy(false)
    if (error) { setErr(error.message); return }
    setEdit(false); load()
  }
  const overdue = f.expected_close_date && f.expected_close_date < today()
  const needsDate = !f.expected_close_date && ['with_customer', 'accepted'].includes(f.stage)

  return (
    <div className={`bg-white rounded-xl border shadow-sm ${overdue || needsDate ? 'border-amber-300' : 'border-slate-100'}`}>
      <div className="flex items-center gap-2 px-5 py-3 border-b border-slate-100">
        <CalendarClock size={16} className="text-green-700" /><h3 className="font-semibold text-sm">{t('Forecast')}</h3>
        <span className="text-[11px] text-slate-400">{t(STAGE_LABEL[f.stage] ?? f.stage)}</span>
        {f.can_edit && !edit && (
          <button onClick={() => { setForm({ close: f.expected_close_date ?? '', custom: f.override != null, prob: String(f.override ?? f.default_prob ?? ''), note: f.override_note ?? '' }); setErr(''); setEdit(true) }}
            className="ml-auto flex items-center gap-1 text-xs font-semibold text-green-700 hover:underline"><Pencil size={12} /> {t(f.expected_close_date ? 'Change' : 'Set close date')}</button>
        )}
      </div>
      <div className="p-5">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
          <div><p className="text-[11px] text-slate-500">{t('Deal value (before GST)')}</p><p className="font-bold text-slate-900">{lakh(f.value)}</p>
            {f.estimated && <p className="text-[10px] text-amber-700">{t('estimated from kW')}</p>}</div>
          <div><p className="text-[11px] text-slate-500">{t('Win chance')}</p><p className="font-bold text-slate-900">{f.prob}%</p>
            <p className="text-[10px] text-slate-400">{f.override != null ? t('changed from {default_prob}%', { default_prob: String(f.default_prob) }) : t('usual for this stage')}</p></div>
          <div><p className="text-[11px] text-slate-500">{t('Weighted value')}</p><p className="font-bold text-green-800">{lakh(f.weighted)}</p></div>
          <div><p className="text-[11px] text-slate-500">{t('Expected close')}</p>
            <p className={`font-bold ${overdue ? 'text-red-600' : 'text-slate-900'}`}>{f.expected_close_date ? shortDate(f.expected_close_date) : '—'}</p>
            <p className="text-[10px] text-slate-400">{overdue ? t('date has passed — update it') : f.slips ? t('moved later {slips}×', { slips: String(f.slips) }) : needsDate ? t('set a date') : ''}</p></div>
        </div>
        {f.override != null && f.override_note && <p className="text-xs text-slate-500 mt-2">{t('Why')} {f.override}%: {f.override_note}</p>}

        {edit && (
          <div className="mt-4 pt-4 border-t border-slate-100 space-y-3">
            <label className="block text-xs text-slate-600">{t('When will the customer decide (advance / job card)?')}
              <input type="date" min={today()} value={form.close} onChange={e => setForm({ ...form, close: e.target.value })}
                className="mt-1 block border border-slate-200 rounded-lg px-3 py-1.5 text-sm" /></label>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input type="checkbox" checked={form.custom} onChange={e => setForm({ ...form, custom: e.target.checked })} />
              {t('This deal\'s chance is different from the usual')} {f.default_prob}{t('% for this stage')}</label>
            {form.custom && (
              <div className="flex flex-wrap gap-2 items-start">
                <input type="number" min={0} max={100} value={form.prob} onChange={e => setForm({ ...form, prob: e.target.value })}
                  className="w-20 border border-slate-200 rounded-lg px-2 py-1.5 text-sm" aria-label={t('Win chance %')} />
                <input value={form.note} maxLength={300} onChange={e => setForm({ ...form, note: e.target.value })} placeholder={t('Why? e.g. paid token advance / chose a competitor')}
                  className="flex-1 min-w-[200px] border border-slate-200 rounded-lg px-3 py-1.5 text-sm" />
              </div>
            )}
            {err && <p className="text-xs text-red-600">{err}</p>}
            <div className="flex gap-2">
              <button onClick={save} disabled={busy} className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-green-700 text-white text-sm font-semibold hover:bg-green-800 disabled:opacity-50">
                {busy && <Loader2 size={14} className="animate-spin" />} {t('Save')}</button>
              <button onClick={() => setEdit(false)} className="flex items-center gap-1 px-3 py-2 rounded-lg text-sm text-slate-600 hover:bg-slate-100"><X size={14} /> {t('Cancel')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

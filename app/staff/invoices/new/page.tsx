'use client'

import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ArrowLeft, Loader2, Plus, Trash2, Package, RotateCcw } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import InvoiceSheet from '@/components/staff/InvoiceSheet'
import { GST_RATES, GST_RATE_OK, GST_STATES, gstinOk, lineFigures, r2, stateName, invoiceNumberProblem, inrWords,
  type ItemLine, type MasterItem, type ProjectInvoice } from '@/lib/invoice'
import { useI18n } from '@/lib/i18n'

// Invoice maker (item_invoice_v1.sql): an item-wise GST tax invoice for any buyer, in the company layout.
// The form is kept on this device until the invoice is issued; the database works out and stores the figures.
const INPUT = 'w-full border border-slate-200 rounded px-2 py-1.5 text-sm bg-white'
const LABEL = 'text-xs text-slate-600 space-y-0.5 block'
const DRAFT_KEY = 'gss-invoice-draft-v1'
const B2CL_LIMIT = 100000, EWAY_LIMIT = 50000
type Line = { d: string; hsn: string; qty: string; unit: string; rate: string; gst: string }
const BLANK_LINE: Line = { d: '', hsn: '', qty: '1', unit: 'Nos', rate: '', gst: '18' }
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)
const blank = () => ({
  date: istToday(), name: '', addr1: '', addr2: '', city: '', bill_code: '34', gstin: '', phone: '',
  same: true, ship_name: '', ship_addr: '', place_code: '34', payment_mode: 'NEFT/RTGS', buyer_order_no: '', order_date: '',
  dispatched_through: '', reverse_charge: false, note: '', lines: [{ ...BLANK_LINE }] as Line[],
})
type Form = ReturnType<typeof blank>
const money = (x: number) => x.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export default function NewInvoicePage() {
  const { t } = useI18n()
  const supabase = createClient()
  const router = useRouter()
  const [f, setF] = useState<Form>(blank)
  const [loaded, setLoaded] = useState(false)
  const [master, setMaster] = useState<MasterItem[]>([])
  const [company, setCompany] = useState<Record<string, string>>({})
  const [cfg, setCfg] = useState<Record<string, string>>({})
  const [nextNo, setNextNo] = useState('')
  const [allowed, setAllowed] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  // Load the draft kept on this device, the materials list and the company details
  useEffect(() => {
    try { const d = localStorage.getItem(DRAFT_KEY); if (d) setF({ ...blank(), ...JSON.parse(d), date: istToday() }) } catch { /* ignore */ }
    setLoaded(true)
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data: me } = await supabase.from('profiles').select('*').eq('id', user.id).single()
      setAllowed(!!me && (['admin', 'task_manager'].includes(me.role) || !!me.invoice_access))
      const [{ data: items }, { data: co }, { data: inv }, { data: nx }] = await Promise.all([
        supabase.from('invoice_items').select('*').order('name'),
        supabase.from('business_settings').select('data').eq('key', 'company').maybeSingle(),
        supabase.from('business_settings').select('data').eq('key', 'invoice').maybeSingle(),
        supabase.rpc('next_invoice_number_preview', { p_date: istToday() }),
      ])
      setMaster((items ?? []) as MasterItem[]); setCompany((co?.data ?? {}) as Record<string, string>); setCfg((inv?.data ?? {}) as Record<string, string>)
      setNextNo(typeof nx === 'string' ? nx : '')
      if (inv?.data?.payment_mode) setF(x => x.payment_mode ? x : { ...x, payment_mode: inv.data.payment_mode })
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => { if (loaded) try { localStorage.setItem(DRAFT_KEY, JSON.stringify(f)) } catch { /* private mode */ } }, [f, loaded])

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF(x => ({ ...x, [k]: v }))
  const setLine = (n: number, patch: Partial<Line>) => setF(x => ({ ...x, lines: x.lines.map((l, j) => j === n ? { ...l, ...patch } : l) }))
  // Picking an item from the materials list fills HSN, unit, rate and GST
  const pick = (n: number, name: string) => {
    const m = master.find(it => it.name.toLowerCase() === name.trim().toLowerCase())
    setLine(n, m ? { d: m.name, hsn: m.hsn ?? '', unit: m.unit, rate: m.rate != null ? String(m.rate) : '', gst: String(Number(m.gst_pct)) } : { d: name })
  }
  // Typing the amount incl. GST works the rate back out
  const fromInclusive = (n: number, v: string) => {
    const l = f.lines[n], amt = Number(v), q = Number(l.qty) || 1, g = Number(l.gst) || 0
    if (!(amt > 0)) return
    setLine(n, { rate: String(r2(amt / (1 + g / 100) / q)) })
  }

  const coCode = (company.gstin ?? '').slice(0, 2) || (String(company.state ?? '').toLowerCase().startsWith('tamil') ? '33' : '34')
  const gstin = f.gstin.replace(/\s/g, '').toUpperCase()
  const billCode = gstin.length >= 2 && /^\d\d/.test(gstin) ? gstin.slice(0, 2) : f.bill_code
  const intra = f.place_code === coCode
  const used = f.lines.filter(l => l.d.trim() || Number(l.rate) > 0)
  const fig = used.map(l => ({ l, ...lineFigures(l) }))
  const taxable = r2(fig.reduce((a, x) => a + x.taxable, 0)), tax = r2(fig.reduce((a, x) => a + x.tax, 0)), total = r2(taxable + tax)
  const round = cfg.round_off === undefined || String(cfg.round_off) !== 'false'
  const grand = round ? Math.round(total) : total
  const goodsValue = r2(fig.filter(x => !x.l.hsn.startsWith('99')).reduce((a, x) => a + x.total, 0))

  // The checks shown beside the form (✔ pass, ⚠ note, ✖ must fix before issuing)
  const checks = useMemo(() => {
    const c: [string, 'ok' | 'warn' | 'bad', string][] = []
    c.push(['Bill-to state code', stateName(billCode) ? 'ok' : 'bad', stateName(billCode) ? billCode : 'pick the state'])
    if (gstin && f.bill_code && gstin.length >= 2 && gstin.slice(0, 2) !== f.bill_code && /^\d\d/.test(gstin)) c.push(['State and GSTIN', 'warn', `GSTIN says ${stateName(gstin.slice(0, 2))}; that is used`])
    c.push(['Place of supply', stateName(f.place_code) ? 'ok' : 'bad', `${stateName(f.place_code)} (${f.place_code})`])
    c.push(['Supply type', 'ok', intra ? 'Intra (CGST + SGST)' : 'Inter (IGST)'])
    c.push(['GSTIN check', !gstin ? 'ok' : gstinOk(gstin) ? 'ok' : 'bad', !gstin ? 'OK (B2C)' : gstinOk(gstin) ? 'OK (B2B)' : 'not valid (format or check digit)'])
    if (!gstin && !intra && grand > B2CL_LIMIT) c.push(['B2C large', 'warn', 'inter-state B2C over ₹1 lakh: reported invoice by invoice (GSTR-1 table 5)'])
    else c.push(['B2C large check', 'ok', 'OK'])
    c.push(['E-way bill', goodsValue > EWAY_LIMIT ? 'warn' : 'ok', goodsValue > EWAY_LIMIT ? `goods worth ₹${money(goodsValue)}: generate an e-way bill before they move` : 'not needed (goods ≤ ₹50,000)'])
    const badRate = used.find(l => !GST_RATE_OK.includes(Number(l.gst)))
    c.push(['GST rate check', badRate ? 'bad' : 'ok', badRate ? `${badRate.gst}% is not a GST rate` : 'OK'])
    const badHsn = used.find(l => !/^\d{4,8}$/.test(l.hsn.trim()))
    c.push(['HSN/SAC check', badHsn ? 'bad' : 'ok', badHsn ? `"${badHsn.d || 'an item'}" needs a 4–8 digit HSN/SAC` : 'OK'])
    const badQty = used.find(l => !(Number(l.qty) > 0) || l.rate === '' || Number(l.rate) < 0 || !l.d.trim())
    if (badQty) c.push(['Items', 'bad', `"${badQty.d || 'a line'}" needs a description, quantity and rate`])
    const prob = nextNo ? invoiceNumberProblem(nextNo) : null
    c.push(['Invoice no. length check', prob ? 'bad' : 'ok', prob ?? (nextNo ? `OK (${nextNo})` : 'OK')])
    const notInList = used.filter(l => l.d.trim() && !master.some(m => m.name.toLowerCase() === l.d.trim().toLowerCase()))
    c.push(['Item master check', notInList.length ? 'warn' : 'ok', notInList.length ? `${notInList.length} item${notInList.length > 1 ? 's' : ''} not in the materials list (fine; add to reuse)` : 'OK'])
    if (!used.length) c.push(['Items', 'bad', 'add at least one item'])
    if (!f.name.trim() || !f.addr1.trim()) c.push(['Buyer', 'bad', 'enter the name and address'])
    return c
  }, [billCode, gstin, f, intra, grand, goodsValue, used, nextNo, master])
  const blocked = checks.some(c => c[1] === 'bad')

  const address = [f.addr1, f.addr2, f.city].map(x => x.trim()).filter(Boolean).join('\n')
  const draft: ProjectInvoice = {
    id: 'draft', invoice_number: nextNo || '(next number)', fy: '', seq: null, invoice_date: f.date, project_id: null, kind: 'items',
    category: 'commercial', customer_name: f.name || 'Buyer name', customer_address: address, customer_mobile: f.phone || null,
    customer_gstin: gstin || null, place_state: stateName(f.place_code), place_code: f.place_code, intra_state: intra, description: '',
    capacity_kw: null, grand_total: grand, goods_share_pct: 0, goods_gst_pct: 0, service_gst_pct: 0, goods_taxable: 0, goods_gst: 0,
    service_taxable: 0, service_gst: 0, hsn_goods: null, sac_service: null, received_before: 0, seller: company, status: 'issued',
    cancel_reason: null, cancelled_at: null, created_at: '', ship_name: f.same ? null : f.ship_name || null, ship_address: f.same ? null : f.ship_addr || null,
    payment_mode: f.payment_mode, buyer_order_no: f.buyer_order_no || null, dispatched_through: f.dispatched_through || null,
    order_date: f.order_date || null, reverse_charge: f.reverse_charge, note: f.note || null, round_off: r2(grand - total), bill_code: billCode,
    lines: fig.map(x => ({ ...x.l, qty: Number(x.l.qty), rate: Number(x.l.rate), gst: Number(x.l.gst), taxable: x.taxable, tax: x.tax })) as ItemLine[],
  }

  async function issue() {
    setErr('')
    if (blocked) return setErr(t('Fix the items marked ✖ first.'))
    if (!window.confirm(t('Issue invoice {v1} to {name} for ₹{v3}?\n\nAn issued invoice cannot be edited; a wrong one is cancelled with a reason and a new one raised.', { v1: String(nextNo || ''), name: String(f.name), v3: String(money(grand)) }))) return
    setBusy(true)
    const { data, error } = await supabase.rpc('raise_item_invoice', { p: {
      date: f.date, name: f.name, address, phone: f.phone, gstin, bill_code: billCode, place_code: f.place_code,
      ship_name: f.same ? '' : f.ship_name, ship_address: f.same ? '' : f.ship_addr, payment_mode: f.payment_mode,
      buyer_order_no: f.buyer_order_no, order_date: f.order_date || null, dispatched_through: f.dispatched_through,
      reverse_charge: f.reverse_charge, note: f.note,
      lines: used.map(l => ({ d: l.d, hsn: l.hsn.trim(), qty: Number(l.qty), unit: l.unit, rate: Number(l.rate), gst: Number(l.gst) })),
    } })
    setBusy(false)
    if (error) return setErr(/raise_item_invoice|schema cache/i.test(error.message) ? 'The invoice maker needs the database update first (supabase/item_invoice_v1.sql, in RUN-IN-SUPABASE.sql).' : error.message)
    try { localStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
    router.push(`/staff/invoices/${(data as { id: string }).id}`)
  }

  if (allowed === false) return <div className="p-10 text-center text-slate-500">{t('Only the CEO, the admin manager and staff given invoice access make invoices.')}</div>
  const states = <>{GST_STATES.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</>

  return (
    <div className="min-h-screen bg-slate-100 print:bg-white">
      <style>{'@page { size: A4; margin: 8mm } @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact } }'}</style>
      <datalist id="gss-items">{master.map(m => <option key={m.id} value={m.name} />)}</datalist>
      <div className="max-w-6xl mx-auto p-3 sm:p-5 space-y-4 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/staff/invoices" className="px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><ArrowLeft size={14} /> {t('Invoices')}</Link>
          <h1 className="text-lg font-bold text-slate-900">{t('New invoice')}</h1>
          <span className="text-xs text-slate-500">{t('GST tax invoice in your layout · number')} {nextNo || '…'}</span>
          <Link href="/staff/invoices/items" className="ml-auto px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><Package size={14} /> {t('Materials list (')}{master.length})</Link>
          <button onClick={() => { if (window.confirm(t('Clear this form and start a new invoice?'))) setF(blank()) }} className="px-3 py-2 bg-white rounded-lg text-sm flex items-center gap-1"><RotateCcw size={13} /> {t('Start over')}</button>
        </div>

        <div className="grid lg:grid-cols-[1fr_300px] gap-4 items-start">
          <div className="space-y-4">
            {/* Invoice facts */}
            <section className="bg-white rounded-xl shadow-sm p-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
              <label className={LABEL}>{t('Invoice date')}<input type="date" className={INPUT} value={f.date} max={istToday()} onChange={e => set('date', e.target.value)} /></label>
              <label className={LABEL}>{t('Mode of payment')}<input className={INPUT} maxLength={40} value={f.payment_mode} onChange={e => set('payment_mode', e.target.value)} /></label>
              <label className={LABEL}>{t('Buyer\'s order no.')}<input className={INPUT} maxLength={60} value={f.buyer_order_no} onChange={e => set('buyer_order_no', e.target.value)} /></label>
              <label className={LABEL}>{t('Order date')}<input type="date" className={INPUT} value={f.order_date} onChange={e => set('order_date', e.target.value)} /></label>
              <label className={LABEL}>{t('Dispatched through')}<input className={INPUT} maxLength={60} value={f.dispatched_through} onChange={e => set('dispatched_through', e.target.value)} /></label>
              <label className={`${LABEL} flex items-center gap-2 pt-5`}><input type="checkbox" checked={f.reverse_charge} onChange={e => set('reverse_charge', e.target.checked)} className="accent-green-600" /> {t('Reverse charge')}</label>
              <p className="col-span-2 text-xs text-slate-500 pt-5">{t('Buyer type:')} <b>{t(gstin ? 'B2B (registered)' : 'B2C (unregistered)')}</b>{t(', from the GSTIN.')}</p>
            </section>

            {/* Buyer */}
            <section className="bg-white rounded-xl shadow-sm p-4 space-y-3">
              <p className="font-semibold text-sm">{t('Bill to (buyer)')}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <label className={`${LABEL} col-span-2`}>{t('Name')}<input className={INPUT} maxLength={120} value={f.name} onChange={e => set('name', e.target.value)} /></label>
                <label className={LABEL}>{t('GSTIN')} <span className="text-slate-400">{t('(empty = unregistered)')}</span><input className={`${INPUT} font-mono uppercase`} maxLength={15} value={f.gstin}
                  onChange={e => { const g = e.target.value.toUpperCase(); setF(x => ({ ...x, gstin: g, ...(g.length >= 2 && stateName(g.slice(0, 2)) ? { bill_code: g.slice(0, 2), place_code: x.place_code === x.bill_code ? g.slice(0, 2) : x.place_code } : {}) })) }} /></label>
                <label className={LABEL}>{t('Phone')}<input className={INPUT} maxLength={20} value={f.phone} onChange={e => set('phone', e.target.value)} /></label>
                <label className={`${LABEL} col-span-2`}>{t('Address line 1')}<input className={INPUT} maxLength={120} value={f.addr1} onChange={e => set('addr1', e.target.value)} /></label>
                <label className={`${LABEL} col-span-2`}>{t('Address line 2')}<input className={INPUT} maxLength={120} value={f.addr2} onChange={e => set('addr2', e.target.value)} /></label>
                <label className={`${LABEL} col-span-2`}>{t('City / PIN')}<input className={INPUT} maxLength={80} value={f.city} onChange={e => set('city', e.target.value)} /></label>
                <label className={LABEL}>{t('State')}<select className={INPUT} value={billCode} disabled={!!gstin && /^\d\d/.test(gstin) && !!stateName(gstin.slice(0, 2))}
                  onChange={e => setF(x => ({ ...x, bill_code: e.target.value, place_code: x.place_code === x.bill_code ? e.target.value : x.place_code }))}>{states}</select></label>
                <label className={LABEL}>{t('Place of supply')}<select className={INPUT} value={f.place_code} onChange={e => set('place_code', e.target.value)}>{states}</select></label>
              </div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.same} onChange={e => set('same', e.target.checked)} className="accent-green-600" /> {t('Ship to the same address')}</label>
              {!f.same && <div className="grid sm:grid-cols-2 gap-3">
                <label className={LABEL}>{t('Ship to (consignee) name')}<input className={INPUT} maxLength={120} value={f.ship_name} onChange={e => set('ship_name', e.target.value)} /></label>
                <label className={LABEL}>{t('Ship to address (one line per row)')}<textarea rows={3} className={INPUT} maxLength={400} value={f.ship_addr} onChange={e => set('ship_addr', e.target.value)} /></label>
              </div>}
            </section>

            {/* Items */}
            <section className="bg-white rounded-xl shadow-sm p-4 space-y-3">
              <p className="font-semibold text-sm">{t('Items')} <span className="text-xs font-normal text-slate-500">{t('Type to pick from the materials list; HSN, unit, rate and GST fill in.')}</span></p>
              {f.lines.map((l, n) => { const x = lineFigures(l); return (
                <div key={n} className="border border-slate-100 rounded-lg p-2 space-y-2">
                  <div className="flex gap-2 items-start">
                    <span className="text-sm font-bold text-slate-500 pt-1.5 w-5">{n + 1}</span>
                    <input list="gss-items" className={INPUT} maxLength={160} value={l.d} placeholder={t('Description of goods / service')} aria-label={t('Item {v1} description', { v1: String(n + 1) })}
                      onChange={e => pick(n, e.target.value)} />
                    <button onClick={() => setF(v => ({ ...v, lines: v.lines.length > 1 ? v.lines.filter((_, j) => j !== n) : [{ ...BLANK_LINE }] }))} aria-label={t('Remove item {v1}', { v1: String(n + 1) })} className="p-1.5 text-slate-300 hover:text-red-600"><Trash2 size={15} /></button>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 pl-7">
                    <label className={LABEL}>{t('HSN/SAC')}<input className={`${INPUT} font-mono`} maxLength={8} value={l.hsn} onChange={e => setLine(n, { hsn: e.target.value.replace(/\D/g, '') })} /></label>
                    <label className={LABEL}>{t('Qty')}<input className={INPUT} inputMode="decimal" value={l.qty} onChange={e => setLine(n, { qty: e.target.value })} /></label>
                    <label className={LABEL}>{t('Unit')}<input className={INPUT} maxLength={12} value={l.unit} onChange={e => setLine(n, { unit: e.target.value })} /></label>
                    <label className={LABEL}>{t('Rate excl. GST')}<input className={INPUT} inputMode="decimal" value={l.rate} onChange={e => setLine(n, { rate: e.target.value })} /></label>
                    <label className={LABEL}>{t('GST')}<select className={INPUT} value={l.gst} onChange={e => setLine(n, { gst: e.target.value })}>
                      {Array.from(new Set([...GST_RATES, Number(l.gst)])).map(r => <option key={r} value={r}>{r}%</option>)}</select></label>
                    <label className={LABEL}>{t('Amount incl. GST')}<input className={INPUT} inputMode="decimal" key={`${n}-${x.total}`} defaultValue={x.total ? String(x.total) : ''}
                      onBlur={e => { if (Number(e.target.value) !== x.total) fromInclusive(n, e.target.value) }} /></label>
                  </div>
                  <p className="pl-7 text-xs text-slate-500">{t('Taxable ₹')}{money(x.taxable)} {t('· GST ₹')}{money(x.tax)} {t('· Total ₹')}{money(x.total)}</p>
                </div>) })}
              <button onClick={() => setF(v => ({ ...v, lines: [...v.lines, { ...BLANK_LINE }] }))} className="text-sm font-semibold text-green-700 flex items-center gap-1"><Plus size={14} /> {t('Add item')}</button>
              <label className={LABEL}>{t('Note printed under the items (optional)')}<textarea rows={2} className={INPUT} maxLength={500} value={f.note} onChange={e => set('note', e.target.value)} /></label>
            </section>
          </div>

          {/* Totals and checks */}
          <aside className="bg-white rounded-xl shadow-sm p-4 space-y-3 lg:sticky lg:top-4">
            <div>
              <p className="text-xs text-slate-500">{t(intra ? 'Intra-state · CGST + SGST' : 'Inter-state · IGST')}</p>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">₹{money(grand)}</p>
              <p className="text-xs text-slate-500 tabular-nums">{t('Taxable ₹')}{money(taxable)} {t('· GST ₹')}{money(tax)}{grand !== total ? t(' · round off {v1}{v2}', { v1: String(grand > total ? '+' : ''), v2: String(money(r2(grand - total))) }) : ''}</p>
              <p className="text-[11px] text-slate-400 mt-1">{grand > 0 ? inrWords(grand) : ''}</p>
            </div>
            <p className={`text-sm font-semibold ${blocked ? 'text-red-700' : 'text-green-700'}`}>{t(blocked ? 'Fix the items marked ✖' : 'All checks pass')}</p>
            <ul className="space-y-1 text-xs">
              {checks.map(([k, st, v]) => (
                <li key={k + v} className="flex gap-1.5"><span className={st === 'ok' ? 'text-green-600' : st === 'warn' ? 'text-amber-600' : 'text-red-600'}>{st === 'ok' ? '✔' : st === 'warn' ? '⚠' : '✖'}</span>
                  <span><b className="text-slate-700">{k}</b> <span className="text-slate-500">{v}</span></span></li>))}
            </ul>
            {err && <p className="text-xs bg-red-50 text-red-700 rounded px-2 py-1.5">{err}</p>}
            <button onClick={issue} disabled={busy || blocked} className="w-full py-2.5 bg-green-600 text-white rounded-lg text-sm font-semibold disabled:opacity-50">
              {busy && <Loader2 size={14} className="inline animate-spin mr-1" />}{t('Issue invoice')}</button>
            <p className="text-[11px] text-slate-400">{t('This form is kept on this device until you issue it. After issuing, print or save as PDF from the invoice page.')}</p>
          </aside>
        </div>
        <p className="text-sm font-semibold text-slate-700">{t('Preview')}</p>
      </div>
      <div className="pb-8"><InvoiceSheet i={draft} cfg={cfg} copy="ORIGINAL FOR RECIPIENT" /></div>
    </div>
  )
}

'use client'

import { halves, r2, STATE_NAME, dmyDash, inrWords, type ProjectInvoice } from '@/lib/invoice'

// The company's tax invoice sheet (A4): seller block with logo, invoice facts, bill to / ship to, two lines
// (goods per kWp, services per job), bill of materials with HSN, GST-rate summary, totals, words, bank, terms.
const money = (x: number) => Number(x).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const qtyText = (x: number) => Number.isInteger(x) ? String(x) : x.toLocaleString('en-IN', { maximumFractionDigits: 2 })
const BLUE = '#1F3864', HEAD = '#D9E1F2'

export default function InvoiceSheet({ i, cfg }: { i: ProjectInvoice; cfg: Record<string, string> }) {
  const co = i.seller ?? {}
  const coCode = (co.gstin ?? '').slice(0, 2) || (String(co.state ?? '').toLowerCase().startsWith('tamil') ? '33' : '34')
  const coState = co.state || STATE_NAME[coCode] || 'Puducherry'
  const buyerCode = i.customer_gstin?.slice(0, 2) || i.place_code
  const sys = i.system_type || 'On-Grid'
  const bom = i.bom ?? []
  const kw = Number(i.capacity_kw) || 0
  const servicePct = r2(100 - Number(i.goods_share_pct))
  const g = halves(Number(i.goods_gst)), s = halves(Number(i.service_gst))
  const taxable = r2(Number(i.goods_taxable) + Number(i.service_taxable))
  const gstTotal = r2(Number(i.goods_gst) + Number(i.service_gst))
  const lines = [
    { d: `Design & Supply of ${kw ? `${qtyText(kw)} kWp ` : ''}${sys} Solar Power Plant${bom.length ? ' as per BOM' : ''} (${i.goods_share_pct}% – Goods)`,
      code: i.hsn_goods ?? '', qty: kw || 1, unit: kw ? 'kWp' : 'Set', taxable: Number(i.goods_taxable), rate: Number(i.goods_gst_pct), gst: Number(i.goods_gst) },
    { d: `Installation, Testing & Commissioning of the above plant (${servicePct}% – Services)`,
      code: i.sac_service ?? '', qty: 1, unit: 'Job', taxable: Number(i.service_taxable), rate: Number(i.service_gst_pct), gst: Number(i.service_gst) },
  ]
  const customDesc = i.description && !/^(design, supply|supply, installation)/i.test(i.description) ? i.description : ''
  // GST-rate summary: the usual slabs plus any other rate on this invoice (e.g. 12% on an old invoice)
  const rates = Array.from(new Set([5, 18, 40, 0, Number(i.goods_gst_pct), Number(i.service_gst_pct)])).sort((a, b) => (a === 0 ? 99 : a) - (b === 0 ? 99 : b))
  const byRate = (rate: number) => {
    const ls = lines.filter(l => l.rate === rate)
    const tx = r2(ls.reduce((a, l) => a + l.taxable, 0)), tax = r2(ls.reduce((a, l) => a + l.gst, 0))
    const h = ls.reduce((a, l) => { const x = halves(l.gst); return { cgst: r2(a.cgst + x.cgst), sgst: r2(a.sgst + x.sgst) } }, { cgst: 0, sgst: 0 })
    return { tx, cgst: i.intra_state ? h.cgst : 0, sgst: i.intra_state ? h.sgst : 0, igst: i.intra_state ? 0 : tax, any: ls.length > 0 }
  }
  const cgst = i.intra_state ? r2(g.cgst + s.cgst) : 0, sgst = i.intra_state ? r2(g.sgst + s.sgst) : 0, igst = i.intra_state ? 0 : gstTotal
  const dash = (x: number, show: boolean) => show && x ? money(x) : '-'
  const addr = (t?: string | null) => String(t ?? '').split(/\n/).map(x => x.trim()).filter(Boolean)
  const shipName = i.ship_name || i.customer_name, shipAddr = i.ship_name || i.ship_address ? addr(i.ship_address) : addr(i.customer_address)
  const terms = cfg.terms || '1. Goods once sold will not be taken back or exchanged.  2. Payment to be made by A/c Payee Cheque / NEFT / RTGS / UPI only.'
  const declaration = cfg.declaration || 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.'
  const bankName = co.bank_name || (!co.bank_account ? co.bank : '')

  const C = 'border border-black px-1.5 py-0.5'
  const H = { backgroundColor: HEAD }
  return (
  <div className="relative max-w-[210mm] mx-auto bg-white p-4 print:p-0 shadow print:shadow-none text-[10.5px] leading-tight text-black" style={{ fontFamily: 'Calibri, Carlito, Arial, sans-serif' }}>
    {i.status === 'cancelled' && <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10"><span className="text-7xl font-black text-red-500/25 -rotate-12">CANCELLED</span></div>}
    <div className="border border-black">
      <p className="text-center text-[20px] font-bold py-1" style={{ color: BLUE }}>TAX INVOICE</p>
      <div className="flex justify-between items-end px-1 pb-0.5 border-b border-black">
        <p className="font-bold text-[11px]">Invoice Type : {i.customer_gstin ? 'B2B (Registered Buyer)' : 'B2C (Unregistered Buyer)'}</p>
        <p className="italic text-[9px]">{sys.toUpperCase()} SOLAR PLANT – SUPPLY &amp; INSTALLATION</p>
      </div>

      {/* Seller + invoice facts */}
      <div className="grid border-b border-black" style={{ gridTemplateColumns: '53% 47%' }}>
        <div className="relative p-1 border-r border-black min-h-[120px]">
          <p className="text-[15px] font-bold text-green-700">{co.name || 'Greenergy Solar Solutions'}</p>
          {addr(co.address).map((l, n) => <p key={n} className="text-[11px]">{l}</p>)}
          {co.gstin && <p className="text-[11px]">GSTIN/UIN : {co.gstin}</p>}
          <p className="text-[11px]">State Name : {coState}, Code : {coCode}</p>
          <p className="text-[9.5px] mt-0.5">{[co.phone && `Ph : ${co.phone}`, co.email && `E-mail : ${co.email}`].filter(Boolean).join('  |  ')}</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/logo.png" alt="" className="absolute right-1 top-1 h-[60px] w-auto" />
        </div>
        <table className="w-full text-[11px] border-collapse">
          <tbody>
            {([['Invoice No.', i.invoice_number], ['Invoice Date', dmyDash(i.invoice_date)], ['Reverse Charge', 'No'], ['Mode of Payment', i.payment_mode ?? cfg.payment_mode ?? ''],
               ['Buyer\'s Order No.', i.buyer_order_no ?? ''], ['Dispatched Through', i.dispatched_through ?? '']] as [string, string][]).map(([k, v], n) => (
              <tr key={k} className={n < 5 ? 'border-b border-black' : ''}><td className="px-1 py-0.5 border-r border-black w-[48%]">{k}</td><td className="px-1 py-0.5 font-bold">{v}</td></tr>))}
          </tbody>
        </table>
      </div>

      {/* Buyer and consignee */}
      <div className="grid border-b border-black" style={{ gridTemplateColumns: '50% 50%' }}>
        {([['Buyer (Bill To)', i.customer_name, addr(i.customer_address), false], ['Consignee (Ship To)', shipName, shipAddr, true]] as [string, string, string[], boolean][]).map(([title, name, lines2, ship]) => (
          <div key={title} className={ship ? '' : 'border-r border-black'}>
            <p className="font-bold text-[11px] px-1 border-b border-black" style={H}>{title}</p>
            <div className="px-1 py-0.5 text-[11px] space-y-px">
              <p className="font-bold uppercase">{name}</p>
              {lines2.map((l, n) => <p key={n}>{l}</p>)}
              <p className="grid grid-cols-[38%_62%]"><span>GSTIN/UIN :</span><span>{i.customer_gstin ?? 'Unregistered'}</span></p>
              <p className="grid grid-cols-[38%_62%]"><span>State Name :</span><span>{STATE_NAME[buyerCode] ?? i.place_state}, Code : {buyerCode}</span></p>
              {ship ? <p className="grid grid-cols-[38%_62%]"><span>Place of Supply :</span><span>{i.place_state} ({i.place_code})</span></p>
                : <p className="grid grid-cols-[38%_62%]"><span>Phone :</span><span>{i.customer_mobile ?? ''}</span></p>}
            </div>
          </div>))}
      </div>

      {/* Items */}
      <table className="w-full border-collapse mt-3 table-fixed">
        <colgroup><col style={{ width: '4.5%' }} /><col style={{ width: '29.5%' }} /><col style={{ width: '9%' }} /><col style={{ width: '6%' }} /><col style={{ width: '5.5%' }} />
          <col style={{ width: '9.5%' }} /><col style={{ width: '11%' }} /><col style={{ width: '6%' }} /><col style={{ width: '9%' }} /><col style={{ width: '10%' }} /></colgroup>
        <thead><tr className="text-[11px] font-bold" style={H}>
          <th className={`${C} text-center`}>Sl No.</th><th className={`${C} text-center`}>Description of Goods</th><th className={`${C} text-center`}>HSN/SAC</th>
          <th className={`${C} text-center`}>Qty</th><th className={`${C} text-center`}>Unit</th><th className={`${C} text-center`}>Rate/Unit excl. GST</th>
          <th className={`${C} text-center`}>Taxable Value (₹)</th><th className={`${C} text-center`}>GST %</th><th className={`${C} text-center`}>GST Amt (₹)</th><th className={`${C} text-center`}>Amount (₹) incl. GST</th>
        </tr></thead>
        <tbody className="text-[11px] tabular-nums">
          {lines.map((l, n) => (
            <tr key={n}>
              <td className="border-x border-black px-1 pt-3 text-center align-top">{n + 1}</td>
              <td className="border-x border-black px-1 pt-3 align-top text-[12px]">{l.d}</td>
              <td className="border-x border-black px-1 pt-3 text-center align-top">{l.code}</td>
              <td className="border-x border-black px-1 pt-3 text-center align-top">{qtyText(l.qty)}</td>
              <td className="border-x border-black px-1 pt-3 text-center align-top">{l.unit}</td>
              <td className="border-x border-black px-1 pt-3 text-right align-top">{money(r2(l.taxable / l.qty))}</td>
              <td className="border-x border-black px-1 pt-3 text-right align-top">{money(l.taxable)}</td>
              <td className="border-x border-black px-1 pt-3 text-center align-top">{l.rate}%</td>
              <td className="border-x border-black px-1 pt-3 text-right align-top">{money(l.gst)}</td>
              <td className="border-x border-black px-1 pt-3 text-right align-top">{money(r2(l.taxable + l.gst))}</td>
            </tr>))}
          {customDesc && <tr><td className="border-x border-black" /><td className="border-x border-black px-1 pt-2 italic text-[10px]">{customDesc}</td>{Array.from({ length: 8 }).map((_, n) => <td key={n} className="border-x border-black" />)}</tr>}
          {bom.length > 0 && <tr><td className="border-x border-black" /><td className="border-x border-black px-1 pt-4 pb-1 text-[9.5px] font-bold italic">Bill of Materials (included in above value):</td>{Array.from({ length: 8 }).map((_, n) => <td key={n} className="border-x border-black" />)}</tr>}
          {bom.map((b, n) => (
            <tr key={'b' + n} className="text-[9.5px]">
              <td className="border-x border-black px-1 text-center">{String.fromCharCode(97 + (n % 26))}{n >= 26 ? Math.floor(n / 26) : ''})</td>
              <td className="border-x border-black px-1 py-[3px]">{b.d}</td>
              <td className="border-x border-black px-1 text-center">{b.hsn}</td>
              <td className="border-x border-black px-1 text-center">{b.qty}</td>
              <td className="border-x border-black px-1 text-center">{b.unit}</td>
              {Array.from({ length: 5 }).map((_, k) => <td key={k} className="border-x border-black" />)}
            </tr>))}
          <tr>{Array.from({ length: 10 }).map((_, n) => <td key={n} className="border-x border-black h-6" />)}</tr>
          <tr className="font-bold">
            <td className={C} colSpan={2}><span className="block text-right text-[12px]">Total</span></td><td className={C} /><td className={C} /><td className={C} /><td className={C} />
            <td className={`${C} text-right`}>{money(taxable)}</td><td className={C} /><td className={`${C} text-right`}>{money(gstTotal)}</td><td className={`${C} text-right`}>{money(i.grand_total)}</td>
          </tr>
        </tbody>
      </table>

      {/* GST-rate summary and totals */}
      <div className="grid mt-3 border-t border-black" style={{ gridTemplateColumns: '73% 27%' }}>
        <table className="w-full border-collapse text-[11px] tabular-nums">
          <thead><tr className="font-bold" style={H}>{['GST Rate', 'Taxable Value', 'CGST', 'SGST', 'IGST'].map(h => <th key={h} className={`${C} text-center`}>{h}</th>)}</tr></thead>
          <tbody>
            {rates.map(rate => { const x = byRate(rate); return (
              <tr key={rate}><td className={`${C} text-center`}>{rate}%</td><td className={`${C} text-right`}>{dash(x.tx, x.any)}</td>
                <td className={`${C} text-right`}>{dash(x.cgst, x.any)}</td><td className={`${C} text-right`}>{dash(x.sgst, x.any)}</td><td className={`${C} text-right`}>{dash(x.igst, x.any)}</td></tr>) })}
            <tr className="font-bold"><td className={`${C} text-center`}>Total</td><td className={`${C} text-right`}>{money(taxable)}</td>
              <td className={`${C} text-right`}>{cgst ? money(cgst) : '-'}</td><td className={`${C} text-right`}>{sgst ? money(sgst) : '-'}</td><td className={`${C} text-right`}>{igst ? money(igst) : '-'}</td></tr>
          </tbody>
        </table>
        <table className="w-full border-collapse text-[11px] tabular-nums">
          <tbody>
            <tr style={H} className="font-bold"><td className={C}>Taxable Amount</td><td className={`${C} text-right`}>{money(taxable)}</td></tr>
            <tr><td className={C}>CGST</td><td className={`${C} text-right`}>{cgst ? money(cgst) : '-'}</td></tr>
            <tr><td className={C}>SGST</td><td className={`${C} text-right`}>{sgst ? money(sgst) : '-'}</td></tr>
            <tr><td className={C}>IGST</td><td className={`${C} text-right`}>{igst ? money(igst) : '-'}</td></tr>
            <tr><td className={C}>Round Off</td><td className={`${C} text-right`}>-</td></tr>
            <tr className="font-bold text-[12px]" style={H}><td className={C}>GRAND TOTAL</td><td className={`${C} text-right`}>₹ {money(i.grand_total)}</td></tr>
          </tbody>
        </table>
      </div>

      <div className="border-t border-black px-1 py-1">
        <p className="italic text-[9px]">Amount Chargeable (in words)</p>
        <p className="font-bold text-[12px] mt-1">{inrWords(Number(i.grand_total))}</p>
      </div>

      <div className="grid border-t border-black" style={{ gridTemplateColumns: '53% 47%' }}>
        <div className="px-1 py-1 border-r border-black text-[11px] space-y-0.5">
          <p className="font-bold text-[12px]">Company&apos;s Bank Details</p>
          {([['A/c Holder Name :', co.bank_holder || co.name || ''], ['Bank Name :', bankName ?? ''], ['A/c No. :', co.bank_account ?? ''], ['IFSC & Branch :', co.bank_ifsc ?? '']] as [string, string][]).map(([k, v]) =>
            <p key={k} className="grid grid-cols-[38%_62%]"><span>{k}</span><span>{v}</span></p>)}
          {co.upi_id && <p className="grid grid-cols-[38%_62%]"><span>UPI :</span><span>{co.upi_id}</span></p>}
        </div>
        <div className="px-1 py-1 flex flex-col justify-between text-right text-[11px] min-h-[90px]">
          <p className="font-bold text-[12px]">for {co.name || 'Greenergy Solar Solutions'}</p>
          <p>Authorised Signatory</p>
        </div>
      </div>

      <div className="border-t border-black px-1 py-1.5 text-[9px] space-y-2">
        <p>Terms &amp; Conditions: {terms}</p>
        <p>Declaration: {declaration}</p>
        <p className="text-center italic">Subject to {coState} Jurisdiction  |  This is a Computer Generated Invoice{i.status === 'cancelled' ? `  |  CANCELLED: ${i.cancel_reason ?? ''}` : ''}</p>
      </div>
    </div>
  </div>
  )
}

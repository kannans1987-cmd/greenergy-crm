import nodemailer from 'nodemailer'

// Email alerts sent through the company Gmail account (SMTP with a Google "app password").
// Set in Vercel → Settings → Environment Variables:
//   GMAIL_USER          greenergypdy@gmail.com
//   GMAIL_APP_PASSWORD  16-letter app password from myaccount.google.com/apppasswords
//   LEAD_EMAIL_TO       who receives new-enquiry emails (comma-separated; defaults to GMAIL_USER)
// Without GMAIL_USER / GMAIL_APP_PASSWORD no email is sent and nothing else is affected.

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

export function mailConfigured(): boolean {
  return Boolean(process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD)
}

function transport() {
  return nodemailer.createTransport({
    host: 'smtp.gmail.com', port: 465, secure: true,
    auth: { user: process.env.GMAIL_USER!, pass: process.env.GMAIL_APP_PASSWORD!.replace(/\s/g, '') },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 10000,
  })
}

export interface AuthLinkEmail { to: string; name: string; kind: 'invite' | 'recovery'; link: string }

/** Staff invite / password-reset email (the link itself comes from lib/auth-links). */
export async function sendAuthLinkEmail(m: AuthLinkEmail): Promise<boolean> {
  if (!mailConfigured()) return false
  const invite = m.kind === 'invite'
  const subject = invite ? 'Your Greenergy staff login: set your password' : 'Reset your Greenergy staff password'
  const intro = invite
    ? 'Your Greenergy staff account has been approved. Press the button to set your password, then sign in with this email address.'
    : 'We received a request to reset the password of your Greenergy staff account. Press the button to choose a new password.'
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937;max-width:520px">
<h2 style="color:#166534;margin:0 0 12px">${invite ? 'Welcome to Greenergy' : 'Password reset'}</h2>
<p>Hello ${esc(m.name || 'there')},</p><p>${intro}</p>
<p style="margin:22px 0"><a href="${esc(m.link)}" style="background:#166534;color:#fff;padding:11px 20px;border-radius:6px;text-decoration:none;font-weight:bold">Set my password</a></p>
<p style="color:#6b7280;font-size:13px">The link works once and expires in 1 hour. If it has expired, use <b>Forgot password</b> on the staff login page.<br>If you did not expect this email, you can ignore it.</p></div>`
  const text = `Hello ${m.name || 'there'},\n\n${intro}\n\n${m.link}\n\nThe link works once and expires in 1 hour.`
  await transport().sendMail({ from: `"Greenergy CRM" <${process.env.GMAIL_USER}>`, to: m.to, subject, text, html })
  return true
}

export interface LeadEmail {
  quotationId: string
  quotationNumber?: string | null
  name: string
  mobile: string
  city?: string | null
  notes?: string | null
}

export async function sendLeadEmail(lead: LeadEmail): Promise<boolean> {
  if (!mailConfigured()) return false
  const user = process.env.GMAIL_USER!
  const to = process.env.LEAD_EMAIL_TO || user
  const site = process.env.NEXT_PUBLIC_SITE_URL || 'https://greenergy-crm.vercel.app'
  const link = `${site}/staff/quotations/${lead.quotationId}`
  const tel = lead.mobile.replace(/[^0-9+]/g, '')
  const wa = tel.replace(/^\+/, '')

  const rows: [string, string][] = [
    ['Name', esc(lead.name)],
    ['Mobile', `<a href="tel:${esc(tel)}">${esc(lead.mobile)}</a> · <a href="https://wa.me/${esc(wa)}">WhatsApp</a>`],
    ['Location', esc(lead.city || '—')],
    ['Quotation', esc(lead.quotationNumber || '—')],
    ['Details', esc(lead.notes || '—').replace(/\r?\n/g, '<br>')],
  ]
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2937">
<h2 style="color:#166534;margin:0 0 12px">New website enquiry</h2>
<table cellpadding="8" style="border-collapse:collapse">${rows.map(([k, v]) =>
    `<tr><td style="border:1px solid #e5e7eb;background:#f9fafb;font-weight:bold;vertical-align:top">${k}</td><td style="border:1px solid #e5e7eb">${v}</td></tr>`).join('')}</table>
<p style="margin:18px 0"><a href="${esc(link)}" style="background:#166534;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open in the CRM</a></p>
<p style="color:#6b7280;font-size:13px">Sent automatically by the Greenergy CRM when the website form is submitted.</p></div>`
  const text = `New website enquiry\n\nName: ${lead.name}\nMobile: ${lead.mobile}\nLocation: ${lead.city || '-'}\nQuotation: ${lead.quotationNumber || '-'}\n\n${lead.notes || ''}\n\nOpen in the CRM: ${link}`

  await transport().sendMail({
    from: `"Greenergy Website" <${user}>`,
    to,
    subject: `New enquiry: ${lead.name}${lead.city ? ' · ' + lead.city : ''} (${lead.mobile})`,
    text, html,
  })
  return true
}

/* ---------------- website chat assistant (website_chat_v1.sql, /api/website-chat) ---------------- */

export interface ChatLine { r: 'u' | 'b'; t: string; at?: string }
export interface ChatEmail {
  id: string
  startedAt: string
  lang: string | null
  page: string | null
  phone: string | null
  email: string | null
  lines: ChatLine[]
  update?: boolean            // the visitor came back and wrote more after the last transcript
}

const IST = (iso?: string | null, withDate = true) => iso
  ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', ...(withDate ? { day: '2-digit', month: 'short', year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit', hour12: true })
  : ''
const chatLink = (id: string) => `${process.env.NEXT_PUBLIC_SITE_URL || 'https://greenergy-crm.vercel.app'}/staff/website-chats?chat=${id}`

function contactRows(c: { phone: string | null; email: string | null }): [string, string][] {
  const rows: [string, string][] = []
  if (c.phone) {
    const tel = c.phone.replace(/[^0-9+]/g, ''), wa = (tel.startsWith('+') ? tel.slice(1) : tel.length === 10 ? '91' + tel : tel)
    rows.push(['Mobile shared', `<a href="tel:${esc(tel)}">${esc(c.phone)}</a> · <a href="https://wa.me/${esc(wa)}">WhatsApp</a>`])
  }
  if (c.email) rows.push(['Email shared', `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`])
  return rows
}
const table = (rows: [string, string][]) => `<table cellpadding="7" style="border-collapse:collapse;margin:0 0 14px">${rows.map(([k, v]) =>
  `<tr><td style="border:1px solid #e5e7eb;background:#f9fafb;font-weight:bold;vertical-align:top">${k}</td><td style="border:1px solid #e5e7eb">${v}</td></tr>`).join('')}</table>`

/** Short alert when a visitor sends the first message. */
export async function sendChatAlertEmail(c: ChatEmail): Promise<boolean> {
  if (!mailConfigured()) return false
  const user = process.env.GMAIL_USER!
  const first = c.lines.find((l) => l.r === 'u')?.t ?? ''
  const rows: [string, string][] = [
    ['First message', `<b>${esc(first).replace(/\r?\n/g, '<br>')}</b>`],
    ['When', esc(IST(c.startedAt))],
    ['Chat language', c.lang === 'ta' ? 'தமிழ் (Tamil)' : 'English'],
    ['Page', esc(c.page || '—')],
    ...contactRows(c),
  ]
  const html = `<div style="font-family:Arial,'Noto Sans Tamil',sans-serif;font-size:15px;color:#1f2937;max-width:620px">
<h2 style="color:#166534;margin:0 0 12px">New chat on the website</h2>
${table(rows)}
<p style="margin:16px 0"><a href="${esc(chatLink(c.id))}" style="background:#166534;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open the chat in the CRM</a></p>
<p style="color:#6b7280;font-size:13px">The full conversation is emailed 15 minutes after the visitor's last message.</p></div>`
  const text = `New chat on the website\n\nFirst message: ${first}\nWhen: ${IST(c.startedAt)}\nPage: ${c.page || '-'}${c.phone ? '\nMobile shared: ' + c.phone : ''}${c.email ? '\nEmail shared: ' + c.email : ''}\n\n${chatLink(c.id)}`
  await transport().sendMail({
    from: `"Greenergy Website Chat" <${user}>`, to: process.env.LEAD_EMAIL_TO || user,
    subject: `New website chat: "${first.slice(0, 70)}${first.length > 70 ? '…' : ''}"`, text, html,
  })
  return true
}

/** The whole conversation, after 15 minutes without a new message. */
export async function sendChatTranscriptEmail(c: ChatEmail): Promise<boolean> {
  if (!mailConfigured()) return false
  const user = process.env.GMAIL_USER!
  const visitorLines = c.lines.filter((l) => l.r === 'u').length
  const rows: [string, string][] = [
    ['Started', esc(IST(c.startedAt))],
    ['Last message', esc(IST(c.lines[c.lines.length - 1]?.at))],
    ['Chat language', c.lang === 'ta' ? 'தமிழ் (Tamil)' : 'English'],
    ['Page', esc(c.page || '—')],
    ['Messages', `${visitorLines} from the visitor · ${c.lines.length - visitorLines} answers`],
    ...contactRows(c),
  ]
  if (!c.phone && !c.email) rows.push(['Contact', 'The visitor did not share a mobile number or email.'])
  const bubbles = c.lines.map((l) => {
    const who = l.r === 'u' ? 'Visitor' : 'Assistant'
    const style = l.r === 'u'
      ? 'background:#14532d;color:#fff;margin:0 0 8px 40px'
      : 'background:#f3f4f6;color:#1f2937;margin:0 40px 8px 0'
    return `<div style="${style};padding:9px 12px;border-radius:12px;font-size:14px;line-height:1.5"><div style="font-size:11px;opacity:.75;margin-bottom:3px">${who}${l.at ? ' · ' + esc(IST(l.at, false)) : ''}</div>${esc(l.t).replace(/\r?\n/g, '<br>')}</div>`
  }).join('')
  const html = `<div style="font-family:Arial,'Noto Sans Tamil',sans-serif;font-size:15px;color:#1f2937;max-width:640px">
<h2 style="color:#166534;margin:0 0 12px">Website chat transcript${c.update ? ' (updated: the visitor wrote again)' : ''}</h2>
${table(rows)}
${bubbles}
<p style="margin:18px 0"><a href="${esc(chatLink(c.id))}" style="background:#166534;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Open in the CRM</a></p>
<p style="color:#6b7280;font-size:13px">Sent automatically 15 minutes after the visitor's last message. Visitor messages are shown exactly as typed.</p></div>`
  const text = `Website chat transcript${c.update ? ' (updated)' : ''}\n\n${rows.map(([k, v]) => `${k}: ${v.replace(/<[^>]+>/g, '')}`).join('\n')}\n\n` +
    c.lines.map((l) => `${l.r === 'u' ? 'Visitor' : 'Assistant'}${l.at ? ' (' + IST(l.at, false) + ')' : ''}: ${l.t}`).join('\n\n') + `\n\n${chatLink(c.id)}`
  const first = c.lines.find((l) => l.r === 'u')?.t ?? ''
  await transport().sendMail({
    from: `"Greenergy Website Chat" <${user}>`, to: process.env.LEAD_EMAIL_TO || user,
    subject: `Website chat${c.update ? ' (updated)' : ''} · ${IST(c.startedAt)} · ${visitorLines} message${visitorLines === 1 ? '' : 's'}${c.phone ? ' · ' + c.phone : ''} · "${first.slice(0, 50)}${first.length > 50 ? '…' : ''}"`,
    text, html,
  })
  return true
}

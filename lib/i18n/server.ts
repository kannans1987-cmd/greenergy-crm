// English / Tamil for server-rendered staff pages: const { t } = getI18n()
// The browser keeps the crm_lang cookie in step with the account (lib/i18n.tsx), and switching
// language refreshes these pages.
import { cookies } from 'next/headers'
import { LANG_COOKIE, isLang, type Lang } from './lang'
import { translate, intlLocale, dateFnsLocale, type Vars } from './translate'

export function getI18n() {
  const c = cookies().get(LANG_COOKIE)?.value
  const lang: Lang = isLang(c) ? c : 'en'
  return { lang, t: (text: string, vars?: Vars) => translate(lang, text, vars), loc: intlLocale(lang), dfLocale: dateFnsLocale(lang) }
}

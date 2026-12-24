// Shared by the server (staff layout) and the browser (lib/i18n.tsx)
export type Lang = 'en' | 'ta'
export const LANG_COOKIE = 'crm_lang'
export const isLang = (v: unknown): v is Lang => v === 'en' || v === 'ta'

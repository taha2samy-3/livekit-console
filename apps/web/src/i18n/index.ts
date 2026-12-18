import i18n from 'i18next';
import ICU from 'i18next-icu';
import { initReactI18next } from 'react-i18next';
import ar from './ar.json';
import en from './en.json';

export type Lang = 'ar' | 'en';
export const LANGS: Lang[] = ['ar', 'en'];
const KEY = 'lkc.lang';

export function initialLang(): Lang {
  const l = document.documentElement.lang;
  return l === 'en' ? 'en' : 'ar';
}

/** ICU plurals/numbers always use Latin digits (doc/07 §5, ADR-013). */
export const icuLocale = (lng: string) => (lng === 'ar' ? 'ar-u-nu-latn' : 'en-u-nu-latn');

void i18n
  .use(new ICU({ parseLngForICU: icuLocale }))
  .use(initReactI18next)
  .init({
    resources: { ar: { translation: ar }, en: { translation: en } },
    lng: initialLang(),
    fallbackLng: 'en',
    interpolation: { escapeValue: false },
    returnNull: false,
  });

/** Switches language and direction without a reload (doc/07 §5). */
export function setLang(lang: Lang) {
  localStorage.setItem(KEY, lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  void i18n.changeLanguage(lang);
}

export default i18n;

export type ThemePref = 'system' | 'light' | 'dark' | 'contrast';
export const THEMES: ThemePref[] = ['system', 'light', 'dark', 'contrast'];
const KEY = 'lkc.theme';

const mq = (q: string) => window.matchMedia?.(q).matches ?? false;

export function resolveTheme(pref: ThemePref): 'light' | 'dark' | 'contrast' {
  if (pref !== 'system') return pref;
  if (mq('(prefers-contrast: more)') || mq('(forced-colors: active)')) return 'contrast';
  return mq('(prefers-color-scheme: dark)') ? 'dark' : 'light';
}

export function getThemePref(): ThemePref {
  const v = localStorage.getItem(KEY);
  return THEMES.includes(v as ThemePref) ? (v as ThemePref) : 'system';
}

export function setThemePref(pref: ThemePref) {
  localStorage.setItem(KEY, pref);
  document.documentElement.dataset.theme = resolveTheme(pref);
}

/** "System" follows OS changes live. */
export function watchSystemTheme(): () => void {
  const queries = [
    '(prefers-color-scheme: dark)',
    '(prefers-contrast: more)',
    '(forced-colors: active)',
  ];
  const onChange = () => {
    if (getThemePref() === 'system') setThemePref('system');
  };
  const lists = queries.map((q) => window.matchMedia?.(q)).filter(Boolean) as MediaQueryList[];
  lists.forEach((l) => l.addEventListener('change', onChange));
  return () => lists.forEach((l) => l.removeEventListener('change', onChange));
}

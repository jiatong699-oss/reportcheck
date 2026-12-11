import { createContext, useContext } from 'react';

export type Lang = 'en' | 'zh';

export function initialLang(): Lang {
  try {
    const saved = localStorage.getItem('rc.lang');
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    /* storage unavailable */
  }
  return 'zh';
}

export function saveLang(lang: Lang) {
  try {
    localStorage.setItem('rc.lang', lang);
  } catch {
    /* ignore */
  }
}

export const LangContext = createContext<{ lang: Lang; setLang: (l: Lang) => void }>({ lang: 'en', setLang: () => {} });

/** Returns a translator: t('English', '中文'). */
export function useT() {
  const { lang } = useContext(LangContext);
  return (en: string, zh: string) => (lang === 'zh' ? zh : en);
}

export function useLang() {
  return useContext(LangContext);
}

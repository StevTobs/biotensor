/**
 * BT-04.01.17 ภาษาไทย / English. Every user-facing string is written as a Thai / English pair at the place it is
 * used: `t('บันทึก', 'Save')` (or `tr(...)` from useT() inside components so they re-render on a change).
 * Thai is the default. The language comes from Application Settings (BT-04.01.15).
 */
import { useSyncExternalStore } from 'react';

export type Lang = 'th' | 'en';

let current: Lang = 'th';
const listeners = new Set<() => void>();

export function setLanguage(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  if (typeof document !== 'undefined') document.documentElement.lang = lang;
  for (const l of listeners) l();
}

export function language(): Lang {
  return current;
}

/** Picks the string for the current language (outside React, e.g. in message helpers). */
export function t(th: string, en: string): string {
  return current === 'en' ? en : th;
}

const subscribe = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

/** Current language; the component re-renders when it changes. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, () => current);
}

/** `const tr = useT(); tr('ไทย', 'English')` */
export function useT(): (th: string, en: string) => string {
  const lang = useLang();
  return (th, en) => (lang === 'en' ? en : th);
}

/** Date / time formatting locale for the current language. */
export function locale(): string {
  return current === 'en' ? 'en-GB' : 'th-TH';
}

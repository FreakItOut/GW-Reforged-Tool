import { useCallback } from 'react';
import type { Locale } from '@shared/contracts';
import { useAppStore } from '@renderer/store';
import { de } from './de';
import { en } from './en';

export type TranslationKey = keyof typeof de;
export type TranslateVars = Record<string, string | number>;
export type TFunction = (key: TranslationKey, vars?: TranslateVars) => string;

const dictionaries: Record<Locale, Record<TranslationKey, string>> = { de, en };

export function translate(locale: Locale, key: TranslationKey, vars?: TranslateVars): string {
  const dict = dictionaries[locale] ?? de;
  let text: string | undefined = dict[key];
  if (text === undefined) {
    if (import.meta.env.DEV) console.warn(`[i18n] missing key "${String(key)}" for locale "${locale}"`);
    text = (de as Record<string, string>)[key as string] ?? String(key);
  }
  if (vars) {
    text = text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
  }
  return text;
}

export function useLocale(): Locale {
  return useAppStore((s) => s.config?.locale ?? 'de');
}

export function useT(): TFunction {
  const locale = useLocale();
  return useCallback<TFunction>((key, vars) => translate(locale, key, vars), [locale]);
}

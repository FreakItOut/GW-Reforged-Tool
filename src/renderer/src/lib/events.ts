import type { Locale } from '@shared/contracts';
import { translate, type TranslationKey } from '@renderer/i18n';

export const EVENT_IDS = [
  'wintersday-january',
  'canthan-new-year',
  'lucky-treats-week',
  'april-fools',
  'sweet-treats-week',
  'anniversary',
  'dragon-festival',
  'wintersday-july',
  'wayfarers-reverie',
  'pirate-week',
  'breast-cancer-awareness',
  'halloween',
  'special-treats-week',
  'wintersday-december',
] as const;

const EVENT_ID_SET = new Set<string>(EVENT_IDS);

function hasEventKey(id: string): boolean {
  return EVENT_ID_SET.has(id);
}

/**
 * Event titles/descriptions: EN uses the backend English text verbatim; DE uses the
 * authored German dictionary entries. Unknown ids always fall back to the backend text.
 */
export function eventTitle(id: string, fallback: string, locale: Locale): string {
  if (locale === 'en') return fallback || translate('en', `event.${id}.title` as TranslationKey);
  if (!hasEventKey(id)) return fallback;
  return translate('de', `event.${id}.title` as TranslationKey);
}

export function eventDescription(id: string, fallback: string, locale: Locale): string {
  if (locale === 'en') return fallback || translate('en', `event.${id}.desc` as TranslationKey);
  if (!hasEventKey(id)) return fallback;
  return translate('de', `event.${id}.desc` as TranslationKey);
}

export function eventCategoryLabel(id: string, locale: Locale): string {
  const map: Record<string, TranslationKey> = {
    'wintersday-january': 'events.cat.winter',
    'wintersday-july': 'events.cat.winter',
    'wintersday-december': 'events.cat.winter',
    'canthan-new-year': 'events.cat.canthan',
    'dragon-festival': 'events.cat.canthan',
    'lucky-treats-week': 'events.cat.spring',
    'sweet-treats-week': 'events.cat.spring',
    'april-fools': 'events.cat.fun',
    'anniversary': 'events.cat.celebration',
    'wayfarers-reverie': 'events.cat.adventure',
    'pirate-week': 'events.cat.fun',
    'breast-cancer-awareness': 'events.cat.awareness',
    halloween: 'events.cat.halloween',
    'special-treats-week': 'events.cat.autumn',
  };
  const key = map[id];
  return key ? translate(locale, key) : '';
}

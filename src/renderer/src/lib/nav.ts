import {
  ArrowLeftRight,
  BookOpen,
  CalendarDays,
  Gamepad2,
  LayoutDashboard,
  Puzzle,
  Radar,
  Settings2,
  Swords,
  type LucideIcon,
} from 'lucide-react';
import type { ViewId } from '@shared/contracts';
import type { TranslationKey } from '@renderer/i18n';

export interface NavItem {
  id: ViewId;
  icon: LucideIcon;
  labelKey: TranslationKey;
  descKey: TranslationKey;
  keywords: string;
}

export const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', icon: LayoutDashboard, labelKey: 'nav.dashboard', descKey: 'nav.desc.dashboard', keywords: 'übersicht dashboard home start' },
  { id: 'game', icon: Gamepad2, labelKey: 'nav.game', descKey: 'nav.desc.game', keywords: 'spiel launcher starten game gw exe' },
  { id: 'mods', icon: Puzzle, labelKey: 'nav.mods', descKey: 'nav.desc.mods', keywords: 'mods tpf gmod dxvk reshade toolbox' },
  { id: 'trade', icon: ArrowLeftRight, labelKey: 'nav.trade', descKey: 'nav.desc.trade', keywords: 'handel trade kamadan ascalon alerts händlerkurse' },
  { id: 'events', icon: CalendarDays, labelKey: 'nav.events', descKey: 'nav.desc.events', keywords: 'ereignisse events kalender wintersday halloween' },
  { id: 'builds', icon: Swords, labelKey: 'nav.builds', descKey: 'nav.desc.builds', keywords: 'builds skillung template codex' },
  { id: 'live', icon: Radar, labelKey: 'nav.live', descKey: 'nav.desc.live', keywords: 'kompass bridge live hud fokus' },
  { id: 'wiki', icon: BookOpen, labelKey: 'nav.wiki', descKey: 'nav.desc.wiki', keywords: 'wissen wiki suche guild wars' },
];

export const SETTINGS_NAV: NavItem = {
  id: 'settings',
  icon: Settings2,
  labelKey: 'nav.settings',
  descKey: 'nav.desc.settings',
  keywords: 'einstellungen settings theme design backup autostart',
};

export const PLAY_NAV = NAV_ITEMS.slice(0, 6);
export const TOOL_NAV = NAV_ITEMS.slice(6);
export const ALL_NAV = [...NAV_ITEMS, SETTINGS_NAV];

export const NAV_GROUPS: { key: string; labelKey: TranslationKey; items: NavItem[] }[] = [
  { key: 'play', labelKey: 'nav.group.play', items: PLAY_NAV },
  { key: 'tools', labelKey: 'nav.group.tools', items: TOOL_NAV },
];

export function navItemFor(id: ViewId): NavItem {
  return ALL_NAV.find((n) => n.id === id) ?? ALL_NAV[0];
}

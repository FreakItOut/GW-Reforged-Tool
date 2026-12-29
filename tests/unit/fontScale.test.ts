import { describe, expect, it } from 'vitest';
import {
  FONT_SCALE_DEFAULT,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  clampFontScale,
} from '@shared/domain/theme';
import {
  applyConfigPatch,
  createDefaultConfig,
  sanitizeConfig,
} from '../../src/main/services/configValidation';

describe('theme.fontScale', () => {
  it('has defaults 1.0 and range 0.85–1.3', () => {
    expect(FONT_SCALE_MIN).toBe(0.85);
    expect(FONT_SCALE_MAX).toBe(1.3);
    expect(FONT_SCALE_DEFAULT).toBe(1);
    expect(createDefaultConfig().theme.fontScale).toBe(1);
  });

  it('clampFontScale clamps into range, rounds to 2 decimals and falls back on non-numbers', () => {
    expect(clampFontScale(1)).toBe(1);
    expect(clampFontScale(0.5)).toBe(0.85);
    expect(clampFontScale(0.849)).toBe(0.85);
    expect(clampFontScale(1.31)).toBe(1.3);
    expect(clampFontScale(5)).toBe(1.3);
    expect(clampFontScale(1.234)).toBe(1.23);
    expect(clampFontScale(0.876)).toBe(0.88);
    expect(clampFontScale(Number.NaN)).toBe(1);
    expect(clampFontScale('1.2')).toBe(1);
    expect(clampFontScale(undefined)).toBe(1);
    expect(clampFontScale(Number.NaN, 1.1)).toBe(1.1);
  });

  it('merges 1.0 silently into old configs without theme.fontScale', () => {
    const legacy = createDefaultConfig() as unknown as Record<string, unknown>;
    delete (legacy.theme as Record<string, unknown>).fontScale;
    const out = sanitizeConfig(legacy, { hasWebhook: false });
    expect(out.config.theme.fontScale).toBe(1);
    expect(out.warnings).toEqual([]);
    // theme without fontScale block entirely
    const bare = sanitizeConfig({ theme: { mode: 'light', accent: 'jade', density: 'compact' } }, { hasWebhook: false });
    expect(bare.config.theme).toEqual({ mode: 'light', accent: 'jade', density: 'compact', fontScale: 1 });
    expect(bare.warnings).toEqual([]);
  });

  it('sanitizes stored values leniently: clamps numbers, warns and falls back for wrong types', () => {
    expect(sanitizeConfig({ theme: { fontScale: 2 } }, { hasWebhook: false }).config.theme.fontScale).toBe(1.3);
    expect(sanitizeConfig({ theme: { fontScale: 0.1 } }, { hasWebhook: false }).config.theme.fontScale).toBe(0.85);
    expect(sanitizeConfig({ theme: { fontScale: 1.117 } }, { hasWebhook: false }).config.theme.fontScale).toBe(1.12);
    const clamped = sanitizeConfig({ theme: { fontScale: 2 } }, { hasWebhook: false });
    expect(clamped.warnings).toEqual([]);
    const wrong = sanitizeConfig({ theme: { fontScale: 'large' } }, { hasWebhook: false });
    expect(wrong.config.theme.fontScale).toBe(1);
    expect(wrong.warnings.some((w) => w.includes('theme.fontScale'))).toBe(true);
  });

  it('strict config:update clamps numeric fontScale and rejects wrong types', () => {
    const cfg = createDefaultConfig();
    expect(applyConfigPatch(cfg, { theme: { fontScale: 1.25 } }, { hasWebhook: false }).theme.fontScale).toBe(1.25);
    expect(applyConfigPatch(cfg, { theme: { fontScale: 1.299 } }, { hasWebhook: false }).theme.fontScale).toBe(1.3);
    expect(applyConfigPatch(cfg, { theme: { fontScale: 0.85 } }, { hasWebhook: false }).theme.fontScale).toBe(0.85);
    expect(applyConfigPatch(cfg, { theme: { fontScale: 0.1 } }, { hasWebhook: false }).theme.fontScale).toBe(0.85);
    expect(applyConfigPatch(cfg, { theme: { fontScale: 9 } }, { hasWebhook: false }).theme.fontScale).toBe(1.3);
    // other theme fields keep working alongside
    const patched = applyConfigPatch(
      cfg,
      { theme: { mode: 'light', accent: 'azure', density: 'compact', fontScale: 1.1 } },
      { hasWebhook: false },
    );
    expect(patched.theme).toEqual({ mode: 'light', accent: 'azure', density: 'compact', fontScale: 1.1 });

    for (const bad of ['1.1', null, true, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(() => applyConfigPatch(cfg, { theme: { fontScale: bad } }, { hasWebhook: false }), String(bad)).toThrow(
        /Invalid config: theme\.fontScale/,
      );
    }
    // unchanged default when omitted
    expect(applyConfigPatch(cfg, { theme: { mode: 'dark' } }, { hasWebhook: false }).theme.fontScale).toBe(1);
  });
});

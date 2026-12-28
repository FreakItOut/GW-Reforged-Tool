import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isAllowedNavigation, stripUrlHash } from '../../src/main/navigation';

const PROD_ENTRY = 'file:///C:/Program%20Files/GW%20Reforged%20Tool/resources/app.asar/out/renderer/index.html';
const DEV_URL = 'http://localhost:5173/';

describe('isAllowedNavigation – production (file:)', () => {
  it('allows the exact entry document, with or without hash changes', () => {
    expect(isAllowedNavigation(PROD_ENTRY, PROD_ENTRY)).toBe(true);
    expect(isAllowedNavigation(`${PROD_ENTRY}#/builds`, `${PROD_ENTRY}#/trade`)).toBe(true); // same-document hash navigation
    expect(isAllowedNavigation(PROD_ENTRY, `${PROD_ENTRY}#hud`)).toBe(true);
    expect(isAllowedNavigation(`${PROD_ENTRY}#hud`, PROD_ENTRY)).toBe(true); // HUD window entry
    expect(isAllowedNavigation(PROD_ENTRY, `${PROD_ENTRY}?x=1`)).toBe(false); // query change is a different document
  });

  it('rejects any other file:// URL (opaque origins must not be compared)', () => {
    expect(isAllowedNavigation(PROD_ENTRY, 'file:///C:/evil.html')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'file:///C:/Program%20Files/GW%20Reforged%20Tool/resources/app.asar/out/renderer/other.html')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'file:///C:/Windows/System32/drivers/etc/hosts')).toBe(false);
    expect(isAllowedNavigation('file:///C:/evil.html', PROD_ENTRY)).toBe(false);
    // Case differences in the path are different URLs on the string level (file URLs are case-sensitive as URLs).
    expect(isAllowedNavigation(PROD_ENTRY, PROD_ENTRY.replace('index.html', 'INDEX.html'))).toBe(false);
  });

  it('rejects http(s), javascript, data and malformed targets in production', () => {
    expect(isAllowedNavigation(PROD_ENTRY, 'https://example.com/')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'http://localhost:5173/')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'javascript:alert(1)')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'data:text/html,<h1>x</h1>')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'about:blank')).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'not a url')).toBe(false);
    expect(isAllowedNavigation('not a url', PROD_ENTRY)).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, '')).toBe(false);
  });
});

describe('isAllowedNavigation – development (rendererUrl)', () => {
  it('allows same-origin navigation on the dev server (with or without trailing slash)', () => {
    expect(isAllowedNavigation(`${DEV_URL}#/builds`, `${DEV_URL}#/trade`, DEV_URL)).toBe(true);
    expect(isAllowedNavigation(DEV_URL, `${DEV_URL}index.html`, DEV_URL)).toBe(true);
    expect(isAllowedNavigation(DEV_URL, 'http://localhost:5173/some/path?x=1', 'http://localhost:5173')).toBe(true);
  });

  it('rejects other origins, ports, schemes and file: URLs in development', () => {
    expect(isAllowedNavigation(DEV_URL, 'http://localhost:5174/', DEV_URL)).toBe(false);
    expect(isAllowedNavigation(DEV_URL, 'http://127.0.0.1:5173/', DEV_URL)).toBe(false);
    expect(isAllowedNavigation(DEV_URL, 'https://evil.example/', DEV_URL)).toBe(false);
    expect(isAllowedNavigation(DEV_URL, 'file:///C:/evil.html', DEV_URL)).toBe(false);
    expect(isAllowedNavigation(PROD_ENTRY, 'file:///C:/evil.html', DEV_URL)).toBe(false);
    expect(isAllowedNavigation(DEV_URL, 'javascript:alert(1)', DEV_URL)).toBe(false);
    // Invalid rendererUrl → fail closed.
    expect(isAllowedNavigation(DEV_URL, 'http://localhost:5173/x', 'not a url')).toBe(false);
  });

  it('still allows same-document hash navigation when the rendererUrl is invalid', () => {
    expect(isAllowedNavigation(`${DEV_URL}#a`, `${DEV_URL}#b`, 'not a url')).toBe(true);
  });
});

describe('stripUrlHash', () => {
  it('removes only the hash fragment', () => {
    expect(stripUrlHash(`${PROD_ENTRY}#hud`)).toBe(PROD_ENTRY);
    expect(stripUrlHash(`${DEV_URL}?a=1#x`)).toBe(`${DEV_URL}?a=1`);
    expect(stripUrlHash('nope')).toBeNull();
  });
});

describe('windows.ts wiring', () => {
  const windowsSrc = readFileSync(join(__dirname, '..', '..', 'src/main/windows.ts'), 'utf8');

  it('uses isAllowedNavigation in will-navigate and no longer compares origins directly', () => {
    expect(windowsSrc).toMatch(/will-navigate[\s\S]{0,400}isAllowedNavigation\(win\.webContents\.getURL\(\), url, this\.options\.rendererUrl\)/);
    expect(windowsSrc).not.toMatch(/current\.origin === next\.origin/);
    expect(windowsSrc).toMatch(/event\.preventDefault\(\);\s*\n\s*safeOpenExternal\(url\);/);
  });

  it('resolveIconPath includes the packaged extraResources location (resources/icon.*)', () => {
    expect(windowsSrc).toContain("join(process.resourcesPath, 'resources', 'icon.ico')");
    expect(windowsSrc).toContain("join(process.resourcesPath, 'resources', 'icon.png')");
    // Existing candidates are kept.
    expect(windowsSrc).toContain("join(process.resourcesPath, 'icon.ico')");
    expect(windowsSrc).toContain("join(__dirname, '../../resources/icon.ico')");
  });
});

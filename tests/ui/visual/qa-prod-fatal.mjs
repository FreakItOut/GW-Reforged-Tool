// Serves the built renderer (out/renderer) without window.gw and verifies the production fatal screen.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:/Users/FreakItOut/Documents/GW Reforged Tool/out/renderer';
const EXE = 'C:/Users/FreakItOut/AppData/Local/ms-playwright/chromium-1255/chrome-win64/chrome.exe';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.join(ROOT, url === '/' ? 'index.html' : url);
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(4319, r));

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:4319/', { waitUntil: 'load' });
await page.waitForTimeout(1500);
const text = await page.evaluate(() => document.body.innerText);
console.log('has fatal:', await page.locator('.fatal-screen').count());
console.log('text:', text.replace(/\s+/g, ' ').slice(0, 220));
console.log('logs:', logs.join(' | ') || 'none');
await browser.close();
server.close();

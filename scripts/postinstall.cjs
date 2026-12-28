// Keeps `npm install` robust in environments where the Electron binary download is slow.
// electron-vite does not require postinstall scripts to be executed for typecheck/tests.
import fs from 'node:fs';
import path from 'node:path';

const marker = path.join('node_modules', 'electron', 'dist', 'electron.exe');
if (process.platform === 'win32' && !fs.existsSync(marker)) {
  console.warn('[postinstall] Electron binary not present yet. Run "node node_modules/electron/install.js" if the app fails to start.');
}

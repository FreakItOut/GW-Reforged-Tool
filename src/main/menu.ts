import { Menu, app, type MenuItemConstructorOptions } from 'electron';

/**
 * Minimal application menu: hidden on Windows/Linux in production, keeps reload/devtools
 * shortcuts in development only. macOS gets the standard minimal app/edit/window menu.
 */
export function setupAppMenu(isDev: boolean): void {
  if (process.platform === 'darwin') {
    const template: MenuItemConstructorOptions[] = [
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ];
    if (isDev) {
      template.push({
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }],
      });
    }
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    return;
  }
  if (isDev) {
    const template: MenuItemConstructorOptions[] = [
      { role: 'fileMenu' },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }],
      },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    return;
  }
  Menu.setApplicationMenu(null);
}

/** True when running unpackaged / with the dev server. */
export function isDevEnvironment(): boolean {
  return !app.isPackaged || !!process.env.ELECTRON_RENDERER_URL;
}

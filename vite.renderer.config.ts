import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

// Standalone renderer preview (browser-only, uses the demo bridge when window.gw is absent).
// The real app is built with electron.vite.config.ts.
export default defineConfig({
  root: resolve('src/renderer'),
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer/src'),
    },
  },
  plugins: [react()],
  server: { port: 5174, strictPort: false },
});

import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve('src/shared'),
      '@renderer': resolve('src/renderer/src'),
      '@main': resolve('src/main'),
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/ui/**/*.test.tsx', 'tests/ui/**/*.test.ts'],
    environment: 'node',
    restoreMocks: true,
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});

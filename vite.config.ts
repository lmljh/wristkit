import { defineConfig } from 'vite';

// The demo is served from GitHub Pages under /wristkit/, so asset paths are relative.
export default defineConfig({
  root: 'demo',
  base: './',
  build: { outDir: '../site', emptyOutDir: true, target: 'es2022', modulePreload: false },
  test: { root: '.', include: ['test/**/*.test.ts'], environment: 'node' },
} as any);

/// <reference types="vitest" />
import { defineConfig } from 'vite';
import { alphaTab } from '@coderline/alphatab-vite';

// BASE_PATH is set by the GitHub Pages workflow (e.g. "/TablatureGod/").
// Locally we use a relative base so the build also works from any folder.
export default defineConfig({
  base: process.env.BASE_PATH ?? './',
  plugins: [alphaTab()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
  worker: {
    format: 'es',
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30000,
  },
});

/// <reference types="vitest/config" />
// The web app's tests run in a browser-like document (happy-dom), with React's act() environment.
// Vite's defineConfig with Vitest's types: `vitest` is the root's, and this file imports nothing
// @md/web does not declare.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/app/test-setup.ts'],
    passWithNoTests: true,
    // Page tests render the whole app, and the indicator tests run the real Pine engine: alone
    // each takes a second or two, but in the full check, beside every other project's tests,
    // they need more than Vitest's 5 s default, and the first of a file more still: a page's code is
    // compiled when it is first asked for.
    testTimeout: 60_000,
  },
});

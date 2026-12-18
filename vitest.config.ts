import { defineConfig } from 'vitest/config';

const projects = ['packages/*', 'apps/server', 'apps/web', 'tools'];

// Every workspace is its own Vitest project; a workspace that needs a browser-like environment
// (apps/web) adds its own vitest.config.ts. Tests import describe/it/expect explicitly: no globals.
export default defineConfig({
  test: {
    projects,
    passWithNoTests: true,
  },
});

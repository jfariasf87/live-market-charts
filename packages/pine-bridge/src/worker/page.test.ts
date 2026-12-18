// The page's own code never holds PineTS: it runs in the worker alone. A subpath the page imports
// that loaded `pinets` would put the whole engine (about 900 KB) in the page's chunks, parsed on
// every chart page. Here loading PineTS fails, so each such subpath must load without it.
import { describe, expect, it, vi } from 'vitest';

vi.mock('pinets', () => {
  throw new Error('PineTS was loaded');
});

/** The subpaths the web app's page code imports (its worker takes `host`). */
const PAGE_SUBPATHS = {
  client: () => import('../client/index.ts'),
  data: () => import('../data/index.ts'),
  decode: () => import('../decode/index.ts'),
  migrate: () => import('../migrate/index.ts'),
  'output-store': () => import('../output-store/index.ts'),
  worker: () => import('../worker/index.ts'),
} as const;

describe('the page’s subpaths', () => {
  it.each(Object.entries(PAGE_SUBPATHS))('%s loads without PineTS', async (_name, load) => {
    await expect(load()).resolves.toBeDefined();
  });

  it('host loads PineTS: the worker loop brings the engine', async () => {
    await expect(import('../host/index.ts')).rejects.toMatchObject({
      cause: { message: 'PineTS was loaded' },
    });
  });
});

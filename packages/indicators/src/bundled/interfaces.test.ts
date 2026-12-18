// The 20 indicators DegenView bundled are being rewritten as originals (PT-06a to PT-06c). A
// rewrite keeps what a user sees and what a saved chart names: the title, the overlay flag, the
// inputs (ids, types, defaults, titles, groups, options and bounds, in order) and the outputs'
// kinds and titles. `test/interfaces.json` holds them as PineTS 0.13.1 read them from DegenView's
// scripts before the rewrite. An input may only be added after the kept ones: IN-1 added VWAP's
// `anchor` and `anchorTime`, whose defaults (the UTC session) are the VWAP the kept ones ran.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { BUNDLED_SOURCES, type BundledSourceId } from './index.ts';
import { runOnPineTs, type ScriptInterface } from './test/pinets.ts';

const KEPT: Readonly<Record<string, ScriptInterface>> = JSON.parse(
  readFileSync(join(import.meta.dirname, 'test', 'interfaces.json'), 'utf8'),
);

describe('rewritten indicators keep their interface', () => {
  const bars = syntheticBars(300, { spacingMs: 3_600_000 });
  for (const [id, kept] of Object.entries(KEPT)) {
    it(`${id} keeps its title, overlay, inputs and outputs`, async () => {
      const source = BUNDLED_SOURCES[id as BundledSourceId];
      expect(source, id).toBeDefined();
      const run = await runOnPineTs(source, bars);
      expect(run.interface).toEqual(kept);
    });
  }
});

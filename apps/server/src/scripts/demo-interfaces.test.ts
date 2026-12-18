// The 9 demo scripts DegenView wrote are being rewritten as originals (PT-06d). A rewrite keeps
// what a user sees and what a saved script or chart names: the name and kind, the title, the
// overlay flag, the inputs (ids, types, defaults, titles, groups, options and bounds, in order)
// and the outputs' kinds and titles. `test/demo-interfaces.json` holds them as PineTS 0.13.1 read
// them from DegenView's demos before the rewrite.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { syntheticBars } from '@md/testkit/candles';
import { describe, expect, it } from 'vitest';
import { DEMO_SCRIPTS } from './demos.ts';
import { runOnPineTs, type ScriptInterface } from './test/pinets.ts';

type DemoInterface = ScriptInterface & { readonly kind: string };

const KEPT: Readonly<Record<string, DemoInterface>> = JSON.parse(
  readFileSync(join(import.meta.dirname, 'test', 'demo-interfaces.json'), 'utf8'),
);

describe('rewritten demos keep their interface', () => {
  const bars = syntheticBars(300, { spacingMs: 3_600_000 });

  it('the demos are the same 9, by name', () => {
    expect(DEMO_SCRIPTS.map((demo) => demo.name).sort()).toEqual(Object.keys(KEPT).sort());
  });

  for (const [name, kept] of Object.entries(KEPT)) {
    it(`${name} keeps its kind, title, overlay, inputs and outputs`, async () => {
      const demo = DEMO_SCRIPTS.find((candidate) => candidate.name === name);
      expect(demo, name).toBeDefined();
      if (demo === undefined) return;
      const run = await runOnPineTs(demo.source, bars);
      expect({ kind: demo.kind, ...run.interface }).toEqual(kept);
    });
  }
});

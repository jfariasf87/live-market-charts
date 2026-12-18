# Pine fixtures

Three folders, of two kinds.

## `scripts/`: original scripts

The 13 `.pine` files are original scripts, written for these fixtures to exercise drawings,
series kinds, a strategy, logs and alerts. Edit them like any other test input.

## `runs/` and `api/`: frozen records of DegenView's engine

These files were recorded in November 2026 by the Pine engine of
[DegenView](https://github.com/degenview/degenview) at commit `f3b55525`, which this app ran
before it moved to PineTS.

- `runs/*.json` (33 files): one run of each script over fixed bars and steps: the output snapshot,
  its deltas, the logs, the alerts and the alert call sites. 13 are runs of `scripts/`; the other
  20 are runs of DegenView's own bundled indicators, which originals have since replaced (their
  source is not in this repository).
- `api/*.json` (3 files): the engine's answers to `compile`, to a session's calls and to faults.

The PineTS adapter's tests read them as the reference to match:

- `packages/protocol/src/pine/fixtures.test.ts` (both folders against the protocol's schemas);
- `packages/pine-bridge/src/decode/decode.test.ts`, `src/output-store/output-store.test.ts` and
  `src/migrate/migrate.test.ts`;
- `packages/pine-bridge/src/pinets/`: `differ.test.ts`, `engine.test.ts`, `series.test.ts`
  (through `test/runner.ts`), `alerts.test.ts` and `strategy.test.ts` (through
  `test/alerts/fixtures.ts`), and `activity.test.ts`, `catalog.test.ts`, `compile.test.ts` and
  `diagnostics.test.ts` (`api/`, through `test/compile/pinets.ts`);
- `packages/pine-lang/src/scan/scan.test.ts` (both folders).

**Nothing can regenerate them.** The Rust `dump_fixtures` example that wrote them went with that
engine. If you change a script in `scripts/`, its run no longer matches it: work out the new
reference by hand, or retire the comparisons that read it.

PineTS's own runs of the same scripts are in `packages/pine-bridge/test/fixtures/pinets/`. Its
`dump.ts` writes those of `scripts/` again; the other 20 cannot be redone either.

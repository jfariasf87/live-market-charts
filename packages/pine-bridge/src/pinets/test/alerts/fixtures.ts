// The recorded runs the alert and strategy tests read: PineTS's raw runs
// (`test/fixtures/pinets/<script>.json`, written by its `dump.ts`), DegenView's runs of the same
// scripts over the same bars (`packages/protocol/test/fixtures/pine/runs/<script>.json`), the
// scripts themselves, and the bars of each recorded step, rebuilt as `dump.ts` builds them.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Candle } from '@md/protocol/base';
import type { PineAlertEvent, StrategyReport, SymbolInfo } from '@md/protocol/pine';
import { syntheticBars } from '@md/testkit/candles';
import type { PineTsAlert } from '../../alerts.ts';
import type { PineTsStrategy } from '../../strategy.ts';

const PACKAGES = resolve(import.meta.dirname, '../../../../..');
const HISTORY = 150;
const TICKS = 3;
/** `dump.ts`'s bar spacing: one hour. */
export const BAR_SECONDS = 3_600;

/** The market `dump.ts` ran on (`test/spike/provider.ts`). */
export const SPIKE_SYMBOL: SymbolInfo = {
  ticker: 'BTCUSDT',
  tickerId: 'BINANCE:BTCUSDT',
  currency: 'USD',
  kind: 'crypto',
  baseCurrency: 'BTC',
  chart: 'standard',
};

/** One step of a PineTS dump: a fresh run over `bars` at `nowMs`. */
export interface RecordedStep {
  readonly label: string;
  readonly bars: readonly Candle[];
  readonly nowMs: number;
  /** That run's whole `ctx.alerts`. */
  readonly alerts: readonly PineTsAlert[];
}

interface PineTsDump {
  readonly steps: readonly {
    readonly label: string;
    readonly bars: number;
    readonly nowMs: number;
    readonly alerts: readonly PineTsAlert[];
  }[];
  readonly final: { readonly strategy: PineTsStrategy | null };
}

/** The parts of a DegenView run fixture these tests compare with. */
export interface DegenViewRun {
  readonly alerts: readonly PineAlertEvent[];
  readonly snapshot: { readonly strategy: StrategyReport | null };
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function pinetsDump(script: string): PineTsDump {
  return readJson(
    resolve(PACKAGES, 'pine-bridge/test/fixtures/pinets', `${script}.json`),
  ) as PineTsDump;
}

/** DegenView's run of `script` (`packages/protocol/test/fixtures/pine/runs`). */
export function degenViewRun(script: string): DegenViewRun {
  return readJson(
    resolve(PACKAGES, 'protocol/test/fixtures/pine/runs', `${script}.json`),
  ) as DegenViewRun;
}

/** The Pine source of a protocol fixture script. */
export function fixtureSource(script: string): string {
  return readFileSync(
    resolve(PACKAGES, 'protocol/test/fixtures/pine/scripts', `${script}.pine`),
    'utf8',
  );
}

/** PineTS's `ctx.strategy` at the dump's last step. */
export function finalStrategy(script: string): PineTsStrategy | null {
  return pinetsDump(script).final.strategy;
}

/** `dump.ts`'s bars: `HISTORY + 2` bars of the corpus walk at one-hour spacing. */
export function dumpBars(): Candle[] {
  return syntheticBars(HISTORY + 2, { spacingMs: BAR_SECONDS * 1_000 });
}

/** `bar` at `tick` of `TICKS`, as `dump.ts`'s `forming` makes it. */
function forming(bar: Candle, tick: number): Candle {
  const close = bar.open + ((bar.close - bar.open) * tick) / TICKS;
  return {
    ...bar,
    closeTime: Number.MAX_SAFE_INTEGER,
    high: Math.max(bar.open, close),
    low: Math.min(bar.open, close),
    close,
    volume: (bar.volume * tick) / TICKS,
  };
}

/** The bars of each step `dump.ts` records, in its order (its `steps`). */
function stepBars(): readonly (readonly Candle[])[] {
  const bars = dumpBars();
  const history = bars.slice(0, HISTORY);
  const next = bars[HISTORY];
  if (next === undefined) throw new Error('the dump has HISTORY + 2 bars');
  const ticks = [1, 2, 2, 3].map((tick) => [...history, forming(next, tick)]);
  return [history, ...ticks, bars.slice(0, HISTORY + 1), bars];
}

/** The recorded steps of `script`, each with its bars; checked against the dump's own counts. */
export function recordedSteps(script: string): RecordedStep[] {
  const steps = pinetsDump(script).steps;
  const bars = stepBars();
  if (steps.length !== bars.length) throw new Error(`${script}: ${steps.length} steps recorded`);
  return steps.map((step, index) => {
    const stepBars = bars[index] ?? [];
    if (stepBars.length !== step.bars) {
      throw new Error(`${script}, ${step.label}: ${step.bars} bars recorded, ${stepBars.length}`);
    }
    return { label: step.label, bars: stepBars, nowMs: step.nowMs, alerts: step.alerts };
  });
}

// Browser bundle entry point for K-09 Playwright performance measurements.
// Exposes `mountBrowserScenario` and `SCENARIO_IDS` on `window.__mdChartBench`.
import {
  type BrowserScenarioHandle,
  DESKTOP_P95_BUDGET_MS,
  mountBrowserScenario,
  SCENARIO_IDS,
  type ScenarioId,
  THROTTLED_4X_P95_BUDGET_MS,
} from './scenarios.ts';

interface ChartBenchApi {
  readonly SCENARIO_IDS: readonly ScenarioId[];
  readonly DESKTOP_P95_BUDGET_MS: number;
  readonly THROTTLED_4X_P95_BUDGET_MS: number;
  mountBrowserScenario(host: HTMLElement, scenarioId: ScenarioId): BrowserScenarioHandle;
}

const target = globalThis as unknown as { __mdChartBench?: ChartBenchApi };
target.__mdChartBench = {
  SCENARIO_IDS,
  DESKTOP_P95_BUDGET_MS,
  THROTTLED_4X_P95_BUDGET_MS,
  mountBrowserScenario,
};

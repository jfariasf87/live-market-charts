// The chart's scripts over its top left: the strip of chips, under the chart's legend, which is
// always there (the bar's values first, the scripts under them), with the chart's top inset under
// the strip so the bars clear both. Nothing moves as the crosshair comes and goes (the user,
// 2026-12-03: a strip that slid down under the legend while it showed slid out from under the
// pointer reaching a chip). Also the settings dialog a chip opens; the script panes' buttons,
// which act on the instances; and the bar that asks for a script's confirm inputs on the chart
// when it was just added, when its settings were applied, or when a pick was asked from them
// (`placing.ts`).
import type { ChartEngine } from '@md/chart/engine';
import type { PineInstanceConfig, PineInstanceId } from '@md/protocol/layout';
import { useEffect, useRef, useState } from 'react';
import type { InstanceStatus } from '../pine-runtime/runtime.ts';
import { type ConfirmPlan, confirmPlan } from '../pine-settings/confirm.ts';
import { SettingsDialog, type SettingsSource } from '../pine-settings/SettingsDialog.tsx';
import { dialogTitle } from '../pine-settings/settings.ts';
import { IndicatorStrip } from './IndicatorStrip.tsx';
import { Placement } from './Placement.tsx';
import { applyPaneAction, paneIds } from './panes.ts';
import { type PlacingRequest, usePlacingStore } from './placing.ts';

/** The room under the strip before the plot's own text starts. */
const STRIP_GAP = 6;
/** The strip's distance from the chart's top on a chart without a legend, or with it turned off. */
const STRIP_TOP = 6;
/** The room between the legend and the strip under it. */
const LEGEND_GAP = 4;

export interface ChartIndicatorsProps {
  readonly chart: ChartEngine | null;
  /** The chart's host, whose taps place a script's confirm inputs. */
  readonly host: HTMLElement | null;
  readonly instances: readonly PineInstanceConfig[];
  readonly statuses: ReadonlyMap<PineInstanceId, InstanceStatus>;
  readonly onInstances: (next: readonly PineInstanceConfig[]) => void;
  readonly onRetry: (id: PineInstanceId) => void;
  /** Where a script's settings are read from: the chart's runs, once they exist. */
  readonly settings: SettingsSource | null;
}

/** A request being answered: its plan, read from the script. */
interface Placing {
  readonly request: PlacingRequest;
  readonly title: string;
  readonly plan: ConfirmPlan;
}

/** The strip, placed over the chart. */
export function ChartIndicators({
  chart,
  host,
  instances,
  settings,
  ...strip
}: ChartIndicatorsProps) {
  const element = useRef<HTMLDivElement>(null);
  const shown = instances.length > 0;
  const [configuring, setConfiguring] = useState<PineInstanceId | null>(null);
  const configured = instances.find((instance) => instance.id === configuring) ?? null;
  const latest = useRef({ instances, statuses: strip.statuses, onInstances: strip.onInstances });
  latest.current = { instances, statuses: strip.statuses, onInstances: strip.onInstances };
  const request = usePlacingStore(
    (state) =>
      state.requests.find((each) => instances.some((one) => one.id === each.instanceId)) ?? null,
  );
  const requestPlacing = usePlacingStore((state) => state.request);
  const finish = usePlacingStore((state) => state.finish);
  const [placing, setPlacing] = useState<Placing | null>(null);
  const [legendBottom, setLegendBottom] = useState(0);
  const stripTop = legendBottom > 0 ? legendBottom + LEGEND_GAP : STRIP_TOP;

  useEffect(() => {
    if (chart === null) return;
    setLegendBottom(chart.legendBottom);
    return chart.on('legendChanged', (event) => setLegendBottom(event.bottom));
  }, [chart]);

  useEffect(() => {
    if (chart === null) return;
    return chart.on('paneAction', (event) => {
      const { instances: now, statuses, onInstances } = latest.current;
      onInstances(applyPaneAction(now, paneIds(now, statuses), event));
    });
  }, [chart]);

  useEffect(() => {
    const strip = element.current;
    if (chart === null) return;
    if (!shown || strip === null) {
      chart.setTopInset(0);
      return;
    }
    const measure = () => chart.setTopInset(stripTop + strip.offsetHeight + STRIP_GAP);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [chart, shown, stripTop]);

  // A request for one of this chart's scripts: read what it asks for from the script itself.
  useEffect(() => {
    if (request === null || settings === null) return;
    const target = latest.current.instances.find((each) => each.id === request.instanceId);
    if (target === undefined) return;
    let current = true;
    const engine = settings.engine();
    void (async () => {
      try {
        const compiled = await engine.compile(target.source);
        const conditional = compiled.inputs.some((input) => input.hasActiveCondition);
        const active = conditional ? await engine.inputActivity(target.source, target.inputs) : {};
        if (!current) return;
        const plan = confirmPlan(compiled.inputs, target.inputs, active, request.only);
        if (plan.steps.length > 0) {
          setPlacing({ request, title: dialogTitle(compiled.declaration), plan });
          return;
        }
        finish(request.instanceId);
        // A script just added opens its settings for what no click sets; one whose settings were
        // just applied does not open them again.
        if (plan.inDialog.length > 0 && request.origin === 'add')
          setConfiguring(request.instanceId);
      } catch {
        // A script that does not compile asks for nothing; its chip says what is wrong.
        if (current) finish(request.instanceId);
      }
    })();
    return () => {
      current = false;
    };
  }, [request, settings, finish]);

  const placingId = placing?.request.instanceId ?? null;
  const placed = instances.find((each) => each.id === placingId) ?? null;
  // The script left the chart while it was being placed: nothing is asked any more.
  useEffect(() => {
    if (placingId !== null && placed === null) {
      finish(placingId);
      setPlacing(null);
    }
  }, [placingId, placed, finish]);

  const done = (next: PineInstanceConfig[] | null) => {
    if (placing === null) return;
    finish(placing.request.instanceId);
    setPlacing(null);
    if (next !== null) strip.onInstances(next);
    if (next !== null && placing.plan.inDialog.length > 0 && placing.request.origin === 'add') {
      setConfiguring(placing.request.instanceId);
    }
  };

  if (!shown) return null;
  return (
    <>
      <div
        ref={element}
        className="pointer-events-none absolute end-16 start-2 z-10"
        style={{ top: stripTop }}
      >
        <IndicatorStrip instances={instances} onSettings={setConfiguring} {...strip} />
        {configured === null || settings === null ? null : (
          <SettingsDialog
            // A dialog for another script starts from that script's settings.
            key={configured.id}
            instance={configured}
            source={settings}
            epoch={strip.statuses.get(configured.id)?.epoch ?? null}
            onApply={(next) => {
              strip.onInstances(
                latest.current.instances.map((each) => (each.id === next.id ? next : each)),
              );
              requestPlacing({ instanceId: next.id, origin: 'settings', only: null });
            }}
            onPick={(next, inputId) => {
              strip.onInstances(
                latest.current.instances.map((each) => (each.id === next.id ? next : each)),
              );
              requestPlacing({ instanceId: next.id, origin: 'settings', only: inputId });
            }}
            onClose={() => setConfiguring(null)}
          />
        )}
      </div>
      {chart === null || host === null || placing === null || placed === null ? null : (
        <Placement
          key={`${placing.request.instanceId}:${placing.request.only ?? ''}`}
          chart={chart}
          host={host}
          title={placing.title}
          steps={placing.plan.steps}
          values={placed.inputs}
          onPlaced={(inputs) =>
            done(
              latest.current.instances.map((each) =>
                each.id === placed.id ? { ...each, inputs } : each,
              ),
            )
          }
          onCancel={() =>
            done(
              placing.request.origin === 'add'
                ? latest.current.instances.filter((each) => each.id !== placed.id)
                : null,
            )
          }
        />
      )}
    </>
  );
}

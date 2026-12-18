// The chart toolbar's Indicators button, left of the timeframe picker: it opens the indicator
// picker for this chart, and a pick goes after the scripts already on it, asking for its confirm
// inputs on the chart. A chart that takes no indicators (a prediction market, a gauge) has it
// disabled.

import { isLineChartSource } from '@md/core/chart/kind';
import type { CatalogTarget } from '@md/indicators/catalog';
import type { MarketRef } from '@md/protocol/base';
import type { PineInstanceConfig } from '@md/protocol/layout';
import { Activity } from 'lucide-react';
import { useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { ToolbarButton } from '../chart/controls.tsx';
import { IndicatorPicker } from './IndicatorPicker.tsx';
import { onChartScriptIds } from './picker.ts';
import { usePlacingStore } from './placing.ts';

export interface IndicatorsButtonProps {
  readonly market: MarketRef;
  readonly instances: readonly PineInstanceConfig[];
  readonly onInstances: (next: readonly PineInstanceConfig[]) => void;
}

/** The button and its picker. */
export function IndicatorsButton({ market, instances, onInstances }: IndicatorsButtonProps) {
  const m = useMessages();
  const [open, setOpen] = useState(false);
  // ⇧Return adds several before the page draws again: each goes after the one before.
  const latest = useRef(instances);
  latest.current = instances;
  const requestPlacing = usePlacingStore((state) => state.request);
  const takesIndicators = !isLineChartSource(market.source);
  const target: CatalogTarget = {
    takesIndicators,
    showVolume: false,
    onChartScriptIds: onChartScriptIds(instances),
  };
  return (
    <>
      <ToolbarButton
        aria-label={m.indicators.buttonLabel}
        title={takesIndicators ? m.indicators.buttonLabel : m.indicators.notSupportedTitle}
        disabled={!takesIndicators}
        onClick={() => setOpen(true)}
      >
        <Activity size={16} aria-hidden />
        <span className="max-md:hidden">{m.indicators.buttonLabel}</span>
      </ToolbarButton>
      <IndicatorPicker
        open={open}
        onOpenChange={setOpen}
        target={target}
        onAdd={(instance) => {
          const next = [...latest.current, instance];
          latest.current = next;
          onInstances(next);
          // The chart asks for the script's confirm inputs, if it has any due.
          requestPlacing({ instanceId: instance.id, origin: 'add', only: null });
        }}
      />
    </>
  );
}

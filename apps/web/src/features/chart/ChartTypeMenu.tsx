// Ported from DegenView src/ui/chart/type_menu.rs (`menu`) (GPL-3.0-only).
// The toolbar's chart-type button and its menu: the types this version draws, in their sections
// (Standard, Lines & Areas, Price-Based), the chart's own checked. The others are not listed while
// `LIST_UNBUILT_TYPES` is off; on, they are listed greyed, as not available yet. A market drawn as
// a line (a prediction market, a CoinMarketCap gauge) has no chart types, so the button is off and
// says why.
import { chartTypesInGroup, isLineChartSource } from '@md/core/chart/kind';
import type { SourceId } from '@md/protocol/base';
import { CHART_GROUPS, CHART_TYPES, type ChartType } from '@md/protocol/layout';
import { ChartCandlestick, ChevronDown } from 'lucide-react';
import { Fragment } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Menu, MenuHeading, MenuSeparator } from '../../ui/Menu.tsx';
import { Choice, Choices, ToolbarButton } from './controls.tsx';
import { isV1ChartType } from './params.ts';

/**
 * Whether the menu lists the types this version does not draw yet, greyed. Off: hidden until they
 * are built, kept for then.
 */
const LIST_UNBUILT_TYPES = false;

/** The types of `group` the menu lists. */
function listedTypes(group: (typeof CHART_GROUPS)[number]): readonly ChartType[] {
  return chartTypesInGroup(group).filter((each) => LIST_UNBUILT_TYPES || isV1ChartType(each));
}

export interface ChartTypeMenuProps {
  /** The type the chart draws. */
  readonly type: ChartType;
  readonly source: SourceId;
  readonly onPick: (type: ChartType) => void;
}

/** The chart-type button and its menu. */
export function ChartTypeMenu({ type, source, onPick }: ChartTypeMenuProps) {
  const m = useMessages();
  const label = m.chartTypes[type];
  if (isLineChartSource(source)) {
    return (
      <ToolbarButton
        disabled
        aria-label={m.chart.chartTypeButtonLabel(label)}
        title={m.chart.lineOnlyReason}
      >
        <ChartCandlestick size={16} aria-hidden />
        <span className="max-sm:hidden">{label}</span>
      </ToolbarButton>
    );
  }
  return (
    <Menu
      trigger={
        <ToolbarButton
          aria-label={m.chart.chartTypeButtonLabel(label)}
          title={m.chart.chartTypeTitle}
        >
          <ChartCandlestick size={16} aria-hidden />
          <span className="max-sm:hidden">{label}</span>
          <ChevronDown size={14} aria-hidden className="text-text-secondary" />
        </ToolbarButton>
      }
    >
      <Choices value={type} onChange={onPick} options={CHART_TYPES}>
        {CHART_GROUPS.map((group, index) => (
          <Fragment key={group}>
            {index === 0 ? null : <MenuSeparator />}
            <MenuHeading>{m.chart.groups[group]}</MenuHeading>
            {listedTypes(group).map((each) => (
              <Choice
                key={each}
                value={each}
                label={m.chartTypes[each]}
                disabled={!isV1ChartType(each)}
                detail={isV1ChartType(each) ? null : m.chart.notAvailableYet}
              />
            ))}
          </Fragment>
        ))}
      </Choices>
    </Menu>
  );
}

// Toolbar grid picker: lets the user switch between grid arrangements (1, 2, 3, 4, 6, 9, and
// MAX_CHARTS_PER_LAYOUT = 16 charts) or add a single chart to the layout. An app that holds
// layouts to fewer charts (`useLayoutLimits`) offers only the arrangements that fit. With 2+ charts
// it also switches the titles over them, whose remove button it takes over while they are hidden.
import { LayoutGrid, Plus, X } from 'lucide-react';
import { useLayoutLimits } from '../../app/limits.ts';
import { useMessages } from '../../i18n/index.ts';
import { Menu, MenuHeading, MenuItem, MenuSeparator } from '../../ui/Menu.tsx';
import { CheckChoice, Choice, Choices, ToolbarButton } from '../chart/controls.tsx';
import { useChartTitles } from '../settings/chartTitles.ts';
import { useChooseSettings } from '../settings/choose.ts';
import { useLayoutSession } from './context.tsx';
import { GRID_PRESETS, gridPresetLabel, matchingGridPreset } from './grid.ts';
import { activeChartOf } from './session.ts';

/** Toolbar control for selecting the active layout's chart grid. */
export function GridPicker() {
  const m = useMessages();
  const { maxCharts } = useLayoutLimits();
  const { session, state } = useLayoutSession();
  const titles = useChartTitles();
  const choose = useChooseSettings();
  const active = state.active;
  const activeChart = activeChartOf(state);
  if (active === null || activeChart === null) return null;

  const presets = GRID_PRESETS.filter((preset) => preset.chartCount <= maxCharts);
  const matched = matchingGridPreset(active.grid);
  const count = active.charts.length;
  const label = m.layout.grid.buttonLabel(count);
  const atLimit = count >= maxCharts;

  return (
    <Menu
      align="end"
      trigger={
        <ToolbarButton aria-label={label} title={label}>
          <LayoutGrid size={16} aria-hidden className="text-text-secondary" />
          <span className="text-caption tabular-nums">{count}</span>
        </ToolbarButton>
      }
    >
      <MenuHeading>{m.layout.grid.title}</MenuHeading>
      <Choices
        value={matched?.id ?? ''}
        options={presets.map((preset) => preset.id)}
        onChange={(id) => {
          const preset = presets.find((each) => each.id === id);
          if (preset !== undefined) session.setGridPreset(preset);
        }}
      >
        {presets.map((preset) => (
          <Choice
            key={preset.id}
            value={preset.id}
            label={gridPresetLabel(preset, m)}
            detail={String(preset.chartCount)}
          />
        ))}
      </Choices>
      <MenuSeparator />
      <MenuItem
        icon={<Plus size={14} aria-hidden />}
        disabled={atLimit}
        onSelect={() => {
          session.addChart();
        }}
      >
        {atLimit ? m.layout.grid.maxCharts(maxCharts) : m.layout.grid.addChart}
      </MenuItem>
      {count > 1 && !titles ? (
        <MenuItem
          icon={<X size={14} aria-hidden />}
          onSelect={() => session.removeChart(activeChart.id)}
        >
          {m.layout.cell.removeTitle}
        </MenuItem>
      ) : null}
      {count > 1 ? (
        <>
          <MenuSeparator />
          <CheckChoice
            checked={titles}
            label={m.settings.charts.titlesTitle}
            onChange={(chartTitles) => choose({ chartTitles })}
          />
        </>
      ) : null}
    </Menu>
  );
}

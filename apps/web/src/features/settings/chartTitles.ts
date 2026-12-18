// Whether each chart of a grid has a title over it, with its market, exchange and timeframe (the
// `chartTitles` setting). The readout on the chart names them too, so the title can go. The
// Settings page and the chart grid's menu switch it.
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { useQuery } from '@tanstack/react-query';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';

export function useChartTitles(): boolean {
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  return settings.data?.settings.chartTitles ?? SETTINGS_DEFAULTS.chartTitles;
}

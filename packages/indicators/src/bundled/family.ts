// Ported from DegenView src/model/indicators/catalog.rs (GPL-3.0-only).
// Indicator families: what an indicator measures, used by the catalog and picker sidebar.

/** What an indicator measures. */
export const FAMILIES = ['trend', 'momentum', 'volatility', 'volume_flow', 'structure'] as const;
export type Family = (typeof FAMILIES)[number];

/** Display title for each indicator family. */
export const FAMILY_TITLES: Readonly<Record<Family, string>> = {
  trend: 'Trend',
  momentum: 'Momentum',
  volatility: 'Volatility',
  volume_flow: 'Volume & Flow',
  structure: 'Structure',
};

/** Returns the user-facing title of `family`. */
export function familyTitle(family: Family): string {
  return FAMILY_TITLES[family];
}

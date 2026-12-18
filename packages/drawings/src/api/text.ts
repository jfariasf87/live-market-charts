// The words `@md/drawings` paints on the canvas: measurement units, inline-text invitations, and
// position tool statistics. The app passes its active message catalog's drawings section; without
// one, every tool uses English (`DRAWING_TEXT_EN`).

/** Every word `@md/drawings` paints on the chart canvas. */
export interface DrawingText {
  /** Faint invitation shown on a selected drawing that has no inline text yet. */
  readonly addText: string;
  /** Placeholder word measured to size an empty Text annotation box. */
  readonly placeholder: string;
  /** Bar count in the ruler, date-and-price range, and line statistics (`1 bar`, `23 bars`). */
  readonly bars: (count: number) => string;
  /** Signed period count in two-point line statistics (`+5 periods`, `-3 periods`). */
  readonly periods: (count: number) => string;
  /** Volume readout line in the date-and-price range tool (`Volume: 1.2K`). */
  readonly volume: (value: string) => string;
  /** Position tool target level label (`Target`). */
  readonly target: string;
  /** Position tool stop level label (`Stop`). */
  readonly stop: string;
  /** Position tool balance suffix (`Amount: 1,250`). */
  readonly amount: (value: string) => string;
  /** Position tool closed P&L label (`Closed P&L: +12.30`). */
  readonly closedPnl: (value: string) => string;
  /** Position tool open P&L label (`Open P&L: +12.30`). */
  readonly openPnl: (value: string) => string;
  /** Position tool unknown P&L label (`P&L: —`). */
  readonly pnl: (value: string) => string;
  /** Position tool heading for a long position (`Long (hypothetical)`). */
  readonly longHypothetical: string;
  /** Position tool heading for a short position (`Short (hypothetical)`). */
  readonly shortHypothetical: string;
  /** Position tool quantity suffix (`Qty: 2.5`). */
  readonly qty: (value: string) => string;
  /** Position tool risk/reward ratio line (`Risk/Reward Ratio: 2.00`). */
  readonly riskReward: (value: string) => string;
}

/** The English defaults used when no custom `DrawingText` is passed. */
export const DRAWING_TEXT_EN: DrawingText = {
  addText: 'Add text',
  placeholder: 'Text',
  bars: (count) => (count === 1 ? '1 bar' : `${count} bars`),
  periods: (count) => `${count >= 0 ? `+${count}` : String(count)} periods`,
  volume: (value) => `Volume: ${value}`,
  target: 'Target',
  stop: 'Stop',
  amount: (value) => `Amount: ${value}`,
  closedPnl: (value) => `Closed P&L: ${value}`,
  openPnl: (value) => `Open P&L: ${value}`,
  pnl: (value) => `P&L: ${value}`,
  longHypothetical: 'Long (hypothetical)',
  shortHypothetical: 'Short (hypothetical)',
  qty: (value) => `Qty: ${value}`,
  riskReward: (value) => `Risk/Reward Ratio: ${value}`,
};

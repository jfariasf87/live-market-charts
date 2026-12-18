// Which of a toolbar's tools go to its More menu: as few as can go so the rest fit the bar's width,
// the least needed first (the highest rank, and of equal ranks the one further right). A pinned
// tool always stays. Groups of tools are set apart by a hairline, which takes room too.

/** One tool as the bar measured it. */
export interface MeasuredTool {
  readonly id: string;
  /** Its width in the bar, in CSS pixels. */
  readonly width: number;
  /** Lower stays longer; `pinned` never goes. */
  readonly rank: number | 'pinned';
  readonly group: string;
}

/** The bar's spacing. */
export interface BarSpacing {
  /** Between two tools. */
  readonly gap: number;
  /** A hairline between two groups, with its margins. */
  readonly separator: number;
  /** The More button, which shows once one tool goes. */
  readonly more: number;
}

/** How wide `tools` are in a row, with their gaps and the hairlines between groups. */
export function rowWidth(tools: readonly MeasuredTool[], spacing: BarSpacing): number {
  let width = 0;
  tools.forEach((tool, index) => {
    const before = tools[index - 1];
    if (before !== undefined) {
      width += spacing.gap;
      if (before.group !== tool.group) width += spacing.separator + spacing.gap;
    }
    width += tool.width;
  });
  return width;
}

/** The tools that go to the menu so that the others fit in `room` pixels. */
export function overflowing(
  tools: readonly MeasuredTool[],
  room: number,
  spacing: BarSpacing,
): ReadonlySet<string> {
  const gone = new Set<string>();
  if (rowWidth(tools, spacing) <= room) return gone;
  const order = tools
    .map((tool, index) => ({ tool, index }))
    .filter(({ tool }) => tool.rank !== 'pinned')
    .sort((a, b) => Number(b.tool.rank) - Number(a.tool.rank) || b.index - a.index);
  for (const { tool } of order) {
    const kept = tools.filter((each) => !gone.has(each.id));
    if (rowWidth(kept, spacing) + spacing.gap + spacing.more <= room) break;
    gone.add(tool.id);
  }
  return gone;
}

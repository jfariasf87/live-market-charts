// @md/drawings/registry: the tools the app draws with, one `ToolSpec` row each. The list is
// append-only: each tool task adds its group's rows here (T-02 lines, T-03 channels and pitchforks,
// T-04 Fibonacci, T-05 shapes, T-06 annotation and forecast), so the framework, the toolbar and
// the tests all read one registry. What a tool is (label, placement, caps, default style) is
// core's table; a row holds only its hooks.
import { V1_DRAWING_TOOL_IDS, type V1DrawingToolId } from '@md/protocol/drawing';
import type { ToolRegistry, ToolSpec } from '../api/index.ts';
import { PRICE_LABEL, TEXT } from '../tools/annotation/index.ts';
import { CHANNEL_TOOL_SPECS } from '../tools/channels/index.ts';
import { FIB_EXTENSION, FIB_RETRACEMENT } from '../tools/fib/index.ts';
import { DATE_AND_PRICE_RANGE, LONG_POSITION, SHORT_POSITION } from '../tools/forecast/index.ts';
import { LINE_TOOL_SPECS } from '../tools/lines/index.ts';
import { ARROW, BRUSH, ELLIPSE, PATH, RECTANGLE } from '../tools/shapes/index.ts';

/** The v1 tools' rows, in the order of `V1_DRAWING_TOOL_IDS`. Tool tasks append here. */
export const V1_TOOL_SPECS: readonly ToolSpec[] = [
  ...LINE_TOOL_SPECS,
  ...CHANNEL_TOOL_SPECS,
  FIB_RETRACEMENT,
  FIB_EXTENSION,
  RECTANGLE,
  ELLIPSE,
  PATH,
  BRUSH,
  ARROW,
  TEXT,
  PRICE_LABEL,
  LONG_POSITION,
  SHORT_POSITION,
  DATE_AND_PRICE_RANGE,
];

/**
 * A registry of `specs`, by tool id. A row for a tool that is not a v1 drawing tool, or a second
 * row for one tool, is a mistake in the list and throws.
 */
export function toolRegistry(specs: readonly ToolSpec[]): ToolRegistry {
  const known: ReadonlySet<string> = new Set(V1_DRAWING_TOOL_IDS);
  const registry = new Map<V1DrawingToolId, ToolSpec>();
  for (const spec of specs) {
    if (!known.has(spec.id)) throw new Error(`${spec.id} is not a v1 drawing tool.`);
    if (registry.has(spec.id)) throw new Error(`${spec.id} has two rows.`);
    registry.set(spec.id, spec);
  }
  return registry;
}

/** The registry the app draws with. */
export const V1_TOOLS: ToolRegistry = toolRegistry(V1_TOOL_SPECS);

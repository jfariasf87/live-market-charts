// Ported from DegenView src/ui/workspace/tool_sidebar.rs (`Menu`, `SLOTS`) and
// src/workspace/drawing/tool_rail.rs (`toggle_tool`, `remember_group_tool`) (GPL-3.0-only).
// What the tool rail holds: the cursor tile, the tiles that open a menu of tools (each showing the
// last tool used from its menu), the ruler and Zoom In. A menu lists the groups of core's
// `TOOL_GROUP_MENUS` in order, each with only the tools this build draws (`V1_TOOLS`); a group or
// a menu with none is left out, so a tool that is not drawn is never offered.
import { ZOOM_IN } from '@md/chart/api';
import { TOOL_GROUP_MENUS, type ToolGroup, toolSpec, toolsInGroup } from '@md/core/drawing/style';
import {
  type DrawingToolId,
  type RULER_TOOL_ID,
  V1_DRAWING_TOOL_IDS,
  type V1DrawingToolId,
} from '@md/protocol/drawing';
import { en, type Messages } from '../../i18n/index.ts';

/** What the rail can arm: a drawing tool, the ruler, or Zoom In. */
export type RailTool = V1DrawingToolId | typeof RULER_TOOL_ID | typeof ZOOM_IN;

/** The menus a tile opens, top to bottom (`Menu`). Patterns have no tool in this build. */
export const RAIL_MENUS = ['lines', 'fib', 'forecast', 'shapes', 'notes'] as const;
export type RailMenu = (typeof RAIL_MENUS)[number];

const MENU_GROUPS: Readonly<Record<RailMenu, readonly ToolGroup[]>> = {
  lines: TOOL_GROUP_MENUS.line,
  fib: TOOL_GROUP_MENUS.fib,
  forecast: TOOL_GROUP_MENUS.forecast,
  shapes: TOOL_GROUP_MENUS.brushArrowShape,
  notes: TOOL_GROUP_MENUS.note,
};

/** What the corner of each tile says it opens (`Menu::corner_label`). */
export const MENU_CORNER_LABELS: Readonly<Record<RailMenu, string>> = en.drawing.menuCorners;

const DRAWN: ReadonlySet<string> = new Set(V1_DRAWING_TOOL_IDS);

/** Whether `tool` is one this build draws. */
export function isDrawnTool(tool: string): tool is V1DrawingToolId {
  return DRAWN.has(tool);
}

/** One heading of a menu and the tools under it. */
export interface MenuSection {
  readonly group: ToolGroup;
  readonly title: string;
  readonly tools: readonly V1DrawingToolId[];
}

/** The sections of `menu`, in order, each with the tools this build draws. */
export function menuSections(menu: RailMenu, messages: Messages = en): MenuSection[] {
  return MENU_GROUPS[menu].flatMap((group) => {
    const tools = toolsInGroup(group).filter(isDrawnTool);
    return tools.length === 0 ? [] : [{ group, title: messages.drawing.groups[group], tools }];
  });
}

/** Every tool `menu` lists, in order. */
export function menuTools(menu: RailMenu): V1DrawingToolId[] {
  return menuSections(menu).flatMap((section) => section.tools);
}

/** The menu `tool` is in (`Menu::contains`); `null` for the ruler, Zoom In and nothing. */
export function menuOf(tool: RailTool | null): RailMenu | null {
  if (tool === null || !isDrawnTool(tool)) return null;
  const group = toolSpec(tool).group;
  return RAIL_MENUS.find((menu) => MENU_GROUPS[menu].includes(group)) ?? null;
}

/** The tool each tile shows and arms at first: the first of its menu. */
export const DEFAULT_MENU_TOOLS: Readonly<Record<RailMenu, V1DrawingToolId>> = {
  lines: 'trend_line',
  fib: 'fib_retracement',
  forecast: 'long_position',
  shapes: 'brush',
  notes: 'text',
};

/** The tool each tile shows: the last one used from its menu. */
export type MenuTools = Readonly<Record<RailMenu, V1DrawingToolId>>;

/**
 * The tiles' tools after `tool` is armed (`remember_group_tool`): its menu's tile shows it from now
 * on. The ruler and Zoom In belong to no menu.
 */
export function rememberTool(tools: MenuTools, tool: RailTool): MenuTools {
  const menu = menuOf(tool);
  if (menu === null || !isDrawnTool(tool) || tools[menu] === tool) return tools;
  return { ...tools, [menu]: tool };
}

/**
 * The tool armed after a tile's click (`toggle_tool`): `tool`, or nothing when it already is, so a
 * second click puts it down.
 */
export function toggledTool(armed: RailTool | null, tool: RailTool | null): RailTool | null {
  return tool === null || armed === tool ? null : tool;
}

/** The localized label of a drawing tool. */
export function drawingToolLabel(tool: DrawingToolId, messages: Messages = en): string {
  return isDrawnTool(tool) ? messages.drawing.tools[tool] : toolSpec(tool).label;
}

/** The label of what the rail arms. */
export function railToolLabel(tool: RailTool, messages: Messages = en): string {
  if (tool === ZOOM_IN) return messages.drawing.tools.zoom_in;
  return messages.drawing.tools[tool];
}

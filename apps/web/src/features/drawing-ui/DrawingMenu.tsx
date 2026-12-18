// Ported from DegenView src/ui/drawing/layer/menu.rs (`open_menu`, `show_menu`, `menu_items`,
// `Action::AddVertex`, `Action::RemoveVertex`) (GPL-3.0-only).
// The menu of a drawing, opened by a right-click or a long touch on it, where the press was: its
// settings, its text, duplicate, copy and paste of its style, lock, hide, its place in the stack,
// a path's vertices, and delete. It acts on the selection when the drawing is in it, else on the
// drawing alone. Escape, a pick or a press outside closes it, and opening or closing it edits
// nothing. A right-click on empty chart is the chart's own menu, not this one.

import { handleAt, handleReach } from '@md/drawings/api';
import { anchorAt, pointOf } from '@md/drawings/framework';
import type { Drawing, DrawingId } from '@md/protocol/drawing';
import {
  ArrowDownToLine,
  ArrowUpToLine,
  BringToFront,
  ClipboardPaste,
  Copy,
  EyeOff,
  Lock,
  LockOpen,
  Minus,
  Palette,
  Plus,
  SendToBack,
  SlidersHorizontal,
  Trash2,
  Type,
} from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import {
  canPasteStyle,
  nearestSegment,
  setAnchorsCommand,
  targetsOf,
  vertexKind,
  withInsertedVertex,
  withoutVertex,
} from './actions.ts';
import { type DrawingUi, type MenuRequest, useDrawingUi } from './context.tsx';
import { textRequestOf } from './overlay.ts';
import { DUPLICATE_DRAWING, shortcutLabel } from './shortcuts.ts';

function Row({
  icon,
  label,
  hint,
  disabled = false,
  destructive = false,
  onSelect,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly hint?: string;
  readonly disabled?: boolean;
  readonly destructive?: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cx(
        'flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none coarse:h-11',
        'data-[highlighted]:bg-selected data-[disabled]:opacity-50',
        destructive ? 'text-down' : 'text-text',
      )}
    >
      <span className={destructive ? undefined : 'text-text-secondary'}>{icon}</span>
      <span className="flex-1">{label}</span>
      {hint === undefined ? null : (
        <span className="ps-6 text-caption text-text-tertiary">{hint}</span>
      )}
    </DropdownMenu.Item>
  );
}

function Separator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-separator" />;
}

/** The vertex of a path under the menu's point, by its handle; `null` on the body. */
export function vertexAt(
  ui: DrawingUi,
  drawing: Drawing,
  point: { x: number; y: number },
): number | null {
  const ctx = ui.context();
  const spec = ui.layer.controller.specOf(drawing);
  if (ctx === null || spec === undefined) return null;
  const geometry = ui.layer.controller.geometry(drawing, ctx);
  if (geometry === null) return null;
  const handle = handleAt(spec.handles(geometry), point, handleReach(false));
  return handle?.part.kind === 'anchor' ? handle.part.index : null;
}

/** "Add vertex here": a vertex where the menu was opened, on the segment nearest it. */
export function insertVertexAt(
  ui: DrawingUi,
  drawing: Drawing,
  point: { x: number; y: number },
): void {
  const ctx = ui.context();
  if (ctx === null) return;
  const path = drawing.anchors.map((anchor) => pointOf(anchor, ctx));
  const segment = nearestSegment(path, false, point);
  if (segment === null) return;
  const command = setAnchorsCommand(
    drawing,
    withInsertedVertex(drawing, segment, anchorAt(point, ctx)),
  );
  if (command !== null) ui.apply([command]);
}

/** "Remove vertex": the vertex under the point, when the path keeps enough without it. */
export function removeVertex(ui: DrawingUi, drawing: Drawing, index: number): void {
  const command = setAnchorsCommand(drawing, withoutVertex(drawing, index));
  if (command !== null) ui.apply([command]);
}

/** The rows for `menu` (`menu_items`). */
function MenuRows({
  ui,
  menu,
  ids,
}: {
  readonly ui: DrawingUi;
  readonly menu: MenuRequest;
  readonly ids: readonly DrawingId[];
}) {
  const m = useMessages();
  const list = ui.session?.drawings ?? [];
  const targets = targetsOf(list, ids);
  const [first] = targets;
  const single = targets.length === 1 ? (first ?? null) : null;
  const allLocked = targets.every((drawing) => drawing.locked === true);
  const editable = targets.some((drawing) => drawing.locked !== true);
  const text = single === null ? null : textRequestOf(ui, single);
  const vertices = single === null ? null : vertexKind(single);
  const vertex = single === null || vertices === null ? null : vertexAt(ui, single, menu);
  const run = (action: Parameters<DrawingUi['run']>[0]) => () => ui.run(action, ids);
  return (
    <>
      <Row
        icon={<SlidersHorizontal size={15} aria-hidden />}
        label={m.drawing.menu.settings}
        hint="↩"
        disabled={single === null || single.locked === true}
        onSelect={() => {
          if (single !== null) ui.openProperties(single.id);
        }}
      />
      {single !== null && text !== null ? (
        <Row
          icon={<Type size={15} aria-hidden />}
          label={(single.text ?? '') === '' ? m.drawing.menu.addText : m.drawing.menu.editText}
          onSelect={() => ui.editText(text)}
        />
      ) : null}
      <Row
        icon={<Copy size={15} aria-hidden />}
        label={m.drawing.menu.duplicate}
        hint={shortcutLabel(DUPLICATE_DRAWING)}
        onSelect={run('duplicate')}
      />
      <Separator />
      <Row
        icon={<Palette size={15} aria-hidden />}
        label={m.drawing.menu.copyStyle}
        disabled={single === null}
        onSelect={run('copy_style')}
      />
      <Row
        icon={<ClipboardPaste size={15} aria-hidden />}
        label={m.drawing.menu.pasteStyle}
        disabled={!canPasteStyle(list, ids, ui.clipboard)}
        onSelect={run('paste_style')}
      />
      <Separator />
      <Row
        icon={allLocked ? <LockOpen size={15} aria-hidden /> : <Lock size={15} aria-hidden />}
        label={allLocked ? m.drawing.menu.unlock : m.drawing.menu.lock}
        onSelect={run('toggle_lock')}
      />
      <Row
        icon={<EyeOff size={15} aria-hidden />}
        label={m.drawing.menu.hide}
        onSelect={run('hide')}
      />
      <Separator />
      <Row
        icon={<ArrowUpToLine size={15} aria-hidden />}
        label={m.drawing.menu.bringForward}
        onSelect={run('forward')}
      />
      <Row
        icon={<ArrowDownToLine size={15} aria-hidden />}
        label={m.drawing.menu.sendBackward}
        onSelect={run('backward')}
      />
      <Row
        icon={<BringToFront size={15} aria-hidden />}
        label={m.drawing.menu.bringToFront}
        onSelect={run('to_front')}
      />
      <Row
        icon={<SendToBack size={15} aria-hidden />}
        label={m.drawing.menu.sendToBack}
        onSelect={run('to_back')}
      />
      {single !== null && vertices !== null ? (
        <>
          <Separator />
          <Row
            icon={<Plus size={15} aria-hidden />}
            label={m.drawing.menu.addVertex}
            disabled={single.locked === true || vertex !== null}
            onSelect={() => insertVertexAt(ui, single, menu)}
          />
          <Row
            icon={<Minus size={15} aria-hidden />}
            label={m.drawing.menu.removeVertex}
            disabled={
              single.locked === true || vertex === null || vertices.count <= vertices.minimum
            }
            onSelect={() => {
              if (vertex !== null) removeVertex(ui, single, vertex);
            }}
          />
        </>
      ) : null}
      <Separator />
      <Row
        icon={<Trash2 size={15} aria-hidden />}
        label={m.drawing.menu.delete}
        hint="⌫"
        destructive
        disabled={!editable}
        onSelect={run('delete')}
      />
    </>
  );
}

/** The menu of a drawing, while one is open. */
export function DrawingMenu() {
  const m = useMessages();
  const ui = useDrawingUi();
  const menu = ui.menu;
  const list = ui.session?.drawings ?? [];
  // The drawing may have gone since the menu opened.
  if (menu === null || !list.some((row) => row.id === menu.id)) return null;
  const ids = ui.selection.includes(menu.id) ? ui.selection : [menu.id];
  return (
    <DropdownMenu.Root
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open) ui.openMenu(null);
      }}
    >
      <DropdownMenu.Trigger asChild>
        <span
          aria-hidden
          className="pointer-events-none absolute size-0"
          style={{ left: menu.x, top: menu.y }}
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          aria-label={m.drawing.menu.ariaLabel}
          className={MENU_PANEL}
        >
          <MenuRows ui={ui} menu={menu} ids={ids} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

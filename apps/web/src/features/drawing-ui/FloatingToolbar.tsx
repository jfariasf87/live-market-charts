// Ported from DegenView src/ui/drawing/layer/menu.rs (`toolbar`, `style_controls`, `divider`)
// (GPL-3.0-only).
// The toolbar that floats over a selection: its tool's quick settings (colours, the width, the
// line's pattern, a text box's font, a position's own switches), "Add text" for a drawing that
// takes it in place, Settings, then lock, hide, duplicate and delete. It sits above the selection,
// or below it when there is no room, inside the plot, and only while nothing is in progress: no
// press held, no menu, no editor, no dialog. A locked drawing offers only the lock, hiding,
// copying and deleting; a selection of several only those too.
import { resolveDrawingStyle } from '@md/core/drawing/style';
import type { Drawing, DrawingCommandBatch } from '@md/protocol/drawing';
import { LINE_DASHES, type LineDash } from '@md/protocol/layout';
import { Copy, EyeOff, Lock, LockOpen, SlidersHorizontal, Trash2, Type } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { type ComponentProps, useLayoutEffect, useRef, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { MENU_PANEL } from '../../ui/Menu.tsx';
import { Choice, Choices } from '../chart/controls.tsx';
import { restyleCommand, targetsOf } from './actions.ts';
import { ColorWell } from './ColorWell.tsx';
import { type DrawingUi, useDrawingUi } from './context.tsx';
import { textRequestOf, useChartTick, usePressing } from './overlay.ts';
import { selectionBounds, toolbarLeft, toolbarPlace } from './place.ts';
import { withEditedStyle } from './properties.ts';
import {
  FONT_SIZES,
  hasStyleControls,
  nearestIndex,
  quickControls,
  WIDTHS,
  withBorderColor,
  withFillColor,
  withLineColor,
} from './quick.ts';

/** A button of the floating toolbar: a bare glyph, 26 px, 44 on a touch screen. */
function IconButton({
  label,
  className,
  ...rest
}: ComponentProps<'button'> & { readonly label: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...rest}
      className={cx(
        'flex size-[26px] shrink-0 items-center justify-center rounded-md text-text hover:bg-hover coarse:size-11',
        className,
      )}
    />
  );
}

/** A switch of the toolbar: a chip that reads its name, lit while on (`value_chip`). */
function Chip({
  label,
  on,
  onToggle,
  children,
}: {
  readonly label: string;
  readonly on: boolean;
  readonly onToggle: () => void;
  readonly children?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={label}
      onClick={onToggle}
      className={cx(
        'h-[22px] shrink-0 rounded-md px-1.5 text-caption text-text-secondary hover:bg-hover coarse:h-11 coarse:px-3',
        on && 'bg-selected text-text',
      )}
    >
      {children ?? label}
    </button>
  );
}

/** A picker of one value of a short list (`menu_picker`): the value now, and the list. */
function Picker<Value extends string>({
  label,
  value,
  options,
  text,
  onPick,
}: {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly Value[];
  readonly text: (value: Value) => string;
  readonly onPick: (value: Value) => void;
}) {
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="h-[22px] shrink-0 rounded-md px-1.5 text-caption text-text hover:bg-hover data-[state=open]:bg-selected coarse:h-11 coarse:px-3"
        >
          {text(value)}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className={MENU_PANEL}
        >
          <Choices value={value} options={options} onChange={onPick}>
            {options.map((option) => (
              <Choice key={option} value={option} label={text(option)} />
            ))}
          </Choices>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function Divider() {
  return <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-separator" />;
}

/** The quick settings of one unlocked drawing. */
function QuickSettings({ ui, drawing }: { readonly ui: DrawingUi; readonly drawing: Drawing }) {
  const m = useMessages();
  const controls = quickControls(drawing);
  const style = resolveDrawingStyle(drawing.style);
  const restyle = (edit: Parameters<typeof withEditedStyle>[1]) => {
    const command = restyleCommand(drawing, withEditedStyle(drawing, edit).style ?? {});
    if (command !== null) ui.apply([command] as DrawingCommandBatch);
  };
  const sizes = FONT_SIZES.map(String);
  const widths = WIDTHS.map(String);
  return (
    <>
      {controls.lineColor ? (
        <ColorWell
          label={m.drawing.toolbar.lineColor}
          color={style.stroke.color}
          onChange={(color) => restyle(withLineColor(drawing, color))}
        />
      ) : null}
      {controls.fillColor ? (
        <ColorWell
          label={m.drawing.toolbar.fillColor}
          color={style.fill.color}
          onChange={(color) => restyle(withFillColor(color))}
        />
      ) : null}
      {controls.borderColor ? (
        <ColorWell
          label={m.drawing.toolbar.borderColor}
          color={style.border.color}
          onChange={(color) => restyle(withBorderColor(color))}
        />
      ) : null}
      {controls.textColor ? (
        <ColorWell
          label={m.drawing.toolbar.textColor}
          color={style.text.color}
          onChange={(color) =>
            restyle((next) => {
              next.text.color = color;
            })
          }
        />
      ) : null}
      {controls.font ? (
        <>
          <Picker
            label={m.drawing.toolbar.fontSize}
            value={sizes[nearestIndex(FONT_SIZES, style.text.size)] ?? '14'}
            options={sizes}
            text={(size) => size}
            onPick={(size) =>
              restyle((next) => {
                next.text.size = Number(size);
              })
            }
          />
          <Chip
            label={m.drawing.toolbar.bold}
            on={style.text.bold}
            onToggle={() =>
              restyle((next) => {
                next.text.bold = !style.text.bold;
              })
            }
          >
            {m.drawing.toolbar.boldGlyph}
          </Chip>
          <Chip
            label={m.drawing.toolbar.italic}
            on={style.text.italic}
            onToggle={() =>
              restyle((next) => {
                next.text.italic = !style.text.italic;
              })
            }
          >
            {m.drawing.toolbar.italicGlyph}
          </Chip>
        </>
      ) : null}
      {controls.width ? (
        <Picker
          label={m.drawing.toolbar.lineWidth}
          value={widths[nearestIndex(WIDTHS, style.stroke.width)] ?? '1'}
          options={widths}
          text={(width) => m.drawing.toolbar.widthPx(width)}
          onPick={(width) =>
            restyle((next) => {
              next.stroke.width = Number(width);
            })
          }
        />
      ) : null}
      {controls.dash ? (
        <Picker<LineDash>
          label={m.drawing.toolbar.lineStyle}
          value={style.stroke.dash}
          options={LINE_DASHES}
          text={(dash) => m.drawing.lineDash[dash]}
          onPick={(dash) =>
            restyle((next) => {
              next.stroke.dash = dash;
            })
          }
        />
      ) : null}
      {controls.position ? (
        <>
          <Chip
            label={m.drawing.toolbar.compact}
            on={style.position.compact}
            onToggle={() =>
              restyle((next) => {
                next.position.compact = !style.position.compact;
              })
            }
          />
          <Chip
            label={m.drawing.toolbar.alwaysStats}
            on={style.position.alwaysStats}
            onToggle={() =>
              restyle((next) => {
                next.position.alwaysStats = !style.position.alwaysStats;
              })
            }
          />
        </>
      ) : null}
    </>
  );
}

/** The toolbar over the selection, or nothing. */
export function FloatingToolbar() {
  const m = useMessages();
  const ui = useDrawingUi();
  const chart = ui.chart;
  useChartTick(chart);
  const pressing = usePressing(ui.host);
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const measured = ref.current?.offsetWidth ?? 0;
    if (measured !== width) setWidth(measured);
  });
  const ctx = ui.context();
  if (
    chart === null ||
    ctx === null ||
    ui.session === null ||
    ui.selection.length === 0 ||
    pressing ||
    ui.layer.controller.state !== 'idle' ||
    ui.menu !== null ||
    ui.textEdit !== null ||
    ui.properties !== null
  ) {
    return null;
  }
  const frame = chart.frame();
  const bounds = selectionBounds(ui.layer.controller, frame, ui.selection, ctx);
  if (bounds === null) return null;
  const targets = targetsOf(ui.session.drawings, ui.selection);
  if (targets.length === 0) return null;
  const place = toolbarPlace(bounds, frame.plot);
  const [first] = targets;
  const single =
    targets.length === 1 && first !== undefined && first.locked !== true ? first : null;
  const allLocked = targets.every((drawing) => drawing.locked === true);
  const request = single === null ? null : textRequestOf(ui, single);
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={m.drawing.toolbar.ariaLabel}
      className="absolute z-20 flex max-w-[calc(100%-16px)] flex-wrap items-center gap-[3px] rounded-[9px] border border-separator bg-surface px-[5px] py-1 shadow-float"
      style={{
        left: toolbarLeft(place.x, width, frame.plot),
        top: place.y,
        transform: place.above ? 'translateY(-100%)' : undefined,
      }}
    >
      {single === null ? null : (
        <>
          <QuickSettings ui={ui} drawing={single} />
          {hasStyleControls(single) ? <Divider /> : null}
          {request === null ? null : (
            <IconButton
              label={(single.text ?? '') === '' ? m.drawing.menu.addText : m.drawing.menu.editText}
              onClick={() => ui.editText(request)}
            >
              <Type size={15} aria-hidden />
            </IconButton>
          )}
          <IconButton
            label={m.drawing.toolbar.settings}
            onClick={() => ui.openProperties(single.id)}
          >
            <SlidersHorizontal size={15} aria-hidden />
          </IconButton>
        </>
      )}
      <IconButton
        label={allLocked ? m.drawing.menu.unlock : m.drawing.menu.lock}
        aria-pressed={allLocked}
        onClick={() => ui.run('toggle_lock')}
        className={cx(allLocked && 'bg-selected')}
      >
        {allLocked ? <Lock size={15} aria-hidden /> : <LockOpen size={15} aria-hidden />}
      </IconButton>
      <IconButton label={m.drawing.menu.hide} onClick={() => ui.run('hide')}>
        <EyeOff size={15} aria-hidden />
      </IconButton>
      <IconButton label={m.drawing.menu.duplicate} onClick={() => ui.run('duplicate')}>
        <Copy size={15} aria-hidden />
      </IconButton>
      <IconButton
        label={m.drawing.menu.delete}
        onClick={() => ui.run('delete')}
        className="text-down"
      >
        <Trash2 size={15} aria-hidden />
      </IconButton>
    </div>
  );
}

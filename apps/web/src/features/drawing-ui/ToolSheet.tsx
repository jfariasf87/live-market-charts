// The drawing tools on a phone: no rail beside the chart, but a button in the chart's toolbar that
// opens a sheet from the bottom with everything the rail has: the cursors, every tool by its
// menu's groups, the ruler and Zoom In, and the options. Every target is 44 px; a tool picked
// arms it and puts the sheet away. Ours: DegenView is a desktop app and has no phone layout.
import { CURSOR_MODES, ZOOM_IN } from '@md/chart/api';
import { MAGNET_MODES } from '@md/core/drawing/magnet';
import { RULER_TOOL_ID } from '@md/protocol/drawing';
import { Eye, EyeOff, Lock, LockOpen, PencilRuler, Trash2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useState } from 'react';
import { useLayout } from '../../app/media.ts';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { Segmented } from '../../ui/Segmented.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useDrawingUi } from './context.tsx';
import { ToolGlyph } from './glyphs.tsx';
import { CursorGlyph, optionLabels, RemoveAllPrompt } from './ToolRail.tsx';
import { menuSections, RAIL_MENUS, type RailTool, railToolLabel } from './tools.ts';

const CHOICE =
  'flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-start text-text select-none hover:bg-hover disabled:opacity-50';

/** The sheet's content. */
function SheetBody({ close }: { readonly close: () => void }) {
  const m = useMessages();
  const ui = useDrawingUi();
  const labels = optionLabels(ui, m);
  const pick = (tool: RailTool) => {
    ui.arm(tool);
    close();
  };
  const tool = (each: RailTool) => (
    <button
      key={each}
      type="button"
      aria-pressed={ui.armed === each}
      disabled={each !== ZOOM_IN && each !== RULER_TOOL_ID && !ui.canDraw}
      onClick={() => pick(each)}
      className={cx(CHOICE, ui.armed === each && 'bg-selected')}
    >
      <span className="text-text-secondary">
        <ToolGlyph tool={each} />
      </span>
      {railToolLabel(each, m)}
    </button>
  );
  return (
    <div className="flex flex-col gap-4">
      {ui.armed === null ? null : (
        <div className="flex items-center justify-between gap-3 rounded-card border border-card-border bg-card px-3 py-2">
          <span>{m.drawing.sheet.drawingWith(railToolLabel(ui.armed, m))}</span>
          <Button
            onClick={() => {
              ui.arm(null);
              close();
            }}
          >
            {m.drawing.sheet.stopDrawing}
          </Button>
        </div>
      )}
      <section aria-label={m.drawing.rail.cursors} className="flex flex-col gap-1">
        <h3 className="px-1 text-caption font-semibold text-text-tertiary uppercase">
          {m.drawing.sheet.cursorHeading}
        </h3>
        <div className="grid grid-cols-2 gap-1">
          {CURSOR_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={ui.armed === null && ui.cursor === mode}
              onClick={() => {
                ui.chooseCursor(mode);
                close();
              }}
              className={cx(CHOICE, ui.armed === null && ui.cursor === mode && 'bg-selected')}
            >
              <span className="text-text-secondary">
                <CursorGlyph mode={mode} />
              </span>
              {m.settings.charts.cursors[mode]}
            </button>
          ))}
        </div>
      </section>
      {RAIL_MENUS.flatMap((menu) => menuSections(menu, m)).map((section) => (
        <section key={section.group} aria-label={section.title} className="flex flex-col gap-1">
          <h3 className="px-1 text-caption font-semibold text-text-tertiary uppercase">
            {section.title}
          </h3>
          <div className="grid grid-cols-2 gap-1">{section.tools.map(tool)}</div>
        </section>
      ))}
      <section aria-label={m.drawing.sheet.measureHeading} className="flex flex-col gap-1">
        <h3 className="px-1 text-caption font-semibold text-text-tertiary uppercase">
          {m.drawing.sheet.measureHeading}
        </h3>
        <div className="grid grid-cols-2 gap-1">
          {([RULER_TOOL_ID, ZOOM_IN] as const).map((each) => tool(each))}
        </div>
      </section>
      <section
        aria-label={m.drawing.sheet.optionsHeading}
        className="flex flex-col gap-2 border-t border-separator pt-3"
      >
        <div className="flex min-h-11 items-center justify-between gap-3">
          <span>{m.drawing.sheet.magnetLabel}</span>
          <Segmented
            label={m.drawing.sheet.magnetLabel}
            value={ui.prefs.magnet}
            options={MAGNET_MODES.map((mode) => ({
              value: mode,
              label: m.settings.charts.magnets[mode],
            }))}
            onChange={(magnet) => ui.setPrefs({ magnet })}
          />
        </div>
        <Switch
          label={m.drawing.sheet.keepDrawingLabel}
          checked={ui.prefs.keepDrawing}
          onChange={(keepDrawing) => ui.setPrefs({ keepDrawing })}
        />
        <Switch
          label={m.settings.charts.valuesTooltipTitle}
          checked={ui.prefs.valuesTooltip}
          onChange={(valuesTooltip) => ui.setPrefs({ valuesTooltip })}
        />
        <div className="grid grid-cols-1 gap-1">
          <button
            type="button"
            className={CHOICE}
            disabled={!ui.lock.any}
            onClick={ui.toggleLockAll}
          >
            {ui.lock.allLocked ? (
              <Lock size={18} aria-hidden />
            ) : (
              <LockOpen size={18} aria-hidden />
            )}
            {labels.lock}
          </button>
          <button
            type="button"
            className={CHOICE}
            disabled={!ui.lock.any && !ui.state.hideAll}
            onClick={ui.toggleHideAll}
          >
            {ui.state.hideAll ? <EyeOff size={18} aria-hidden /> : <Eye size={18} aria-hidden />}
            {labels.hide}
          </button>
          <button
            type="button"
            className={cx(CHOICE, 'text-down')}
            disabled={!ui.lock.any}
            onClick={() => ui.askRemoveAll(true)}
          >
            <Trash2 size={18} aria-hidden />
            {labels.remove}
          </button>
        </div>
      </section>
    </div>
  );
}

/** The chart toolbar's button that opens the sheet; a phone's only, the rail has the rest. */
export function DrawingToolsButton() {
  const m = useMessages();
  const ui = useDrawingUi();
  const layout = useLayout();
  const [open, setOpen] = useState(false);
  if (layout !== 'phone') return null;
  const armed = ui.armed;
  const label =
    armed === null
      ? m.drawing.sheet.buttonLabel
      : m.drawing.sheet.buttonArmed(railToolLabel(armed, m));
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <ToolbarButton
          aria-label={label}
          title={label}
          className={cx(armed !== null && 'bg-selected')}
        >
          {armed === null ? (
            <PencilRuler size={16} aria-hidden />
          ) : (
            <ToolGlyph tool={armed} size={16} />
          )}
        </ToolbarButton>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-card bg-surface shadow-float"
        >
          <div className="flex min-h-14 shrink-0 items-center justify-between border-b border-separator px-4">
            <Dialog.Title className="text-body font-semibold">
              {m.drawing.sheet.buttonLabel}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button tone="quiet">{m.common.done}</Button>
            </Dialog.Close>
          </div>
          <div className="overflow-y-auto p-3 pb-[max(12px,env(safe-area-inset-bottom))]">
            <SheetBody close={() => setOpen(false)} />
          </div>
        </Dialog.Content>
      </Dialog.Portal>
      <RemoveAllPrompt ui={ui} />
    </Dialog.Root>
  );
}

// Compare overlays controls: toolbar button and popover for adding, hiding/showing, switching
// scale mode, and removing compared markets on the active chart, plus a compact overlay strip
// shown over each chart that holds overlays so every overlay can be toggled or removed by tap.
// The strip names each market's exchange and its last price, so a chart comparing BTCUSDT on two
// exchanges says which is which, and says when a market's data did not load, has no history or
// stopped being live, with a tap to load it again (`compareNote`).
import { axisCannotCompare, takesOverlays } from '@md/chart/overlay';
import { formatPrice, PRICE_FORMAT_AUTO } from '@md/core/chart/format';
import { type OverlayCommand, overlayName } from '@md/core/chart/overlay';
import { marketKey } from '@md/core/market/instrument';
import { MarketRef, SOURCE_DISPLAY_NAMES, SOURCE_IDS, type SourceId } from '@md/protocol/base';
import type {
  ChartConfig,
  CompareOverlay,
  OverlayScale,
  PriceScaleMode,
} from '@md/protocol/layout';
import { Eye, EyeOff, GitCompareArrows, RotateCw, Search, Trash2, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { useState } from 'react';
import { useResolvedTheme } from '../../app/media.ts';
import { comparePalette } from '../../app/theme.ts';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { ToolbarButton } from '../chart/controls.tsx';
import { useSymbolPicker } from '../symbol-search/api.ts';
import { type CompareNote, type CompareStatus, compareNote } from './compareStatus.ts';
import { useLayoutSession } from './context.tsx';
import { activeChartOf } from './session.ts';

function packedToCss(color: number): string {
  const hex = (color >>> 8).toString(16).padStart(6, '0');
  return `#${hex}`;
}

const SCALE_KINDS = ['price', 'main', 'own'] as const satisfies readonly OverlayScale['kind'][];

type ScaleKind = (typeof SCALE_KINDS)[number];

function isScaleKind(value: string): value is ScaleKind {
  return (SCALE_KINDS as readonly string[]).includes(value);
}

const ICON_BUTTON =
  'flex size-5 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text coarse:size-11';

/** The button that loads a compared market again, where its note says a retry helps. */
function RetryButton({
  name,
  note,
  status,
}: {
  readonly name: string;
  readonly note: CompareNote | null;
  readonly status: CompareStatus | undefined;
}) {
  const m = useMessages();
  const what = note?.retry ?? null;
  if (what === null || status === undefined) return null;
  return (
    <button
      type="button"
      aria-label={m.layout.compare.retryCompare(name)}
      title={m.layout.compare.retryCompare(name)}
      onClick={() => status.retry(what)}
      className={ICON_BUTTON}
    >
      <RotateCw size={12} aria-hidden />
    </button>
  );
}

/** Compact overlay strip over one chart cell: always reachable by tap (no hover required). */
export function OverlayStrip({
  overlays,
  statuses,
  onCommand,
}: {
  readonly overlays: readonly CompareOverlay[];
  readonly statuses: readonly CompareStatus[];
  readonly onCommand: (command: OverlayCommand) => void;
}) {
  const m = useMessages();
  if (overlays.length === 0) return null;
  const byId = new Map(statuses.map((status) => [status.entry.id, status]));

  return (
    <section
      aria-label={m.layout.compare.stripLabel}
      className="pointer-events-none absolute top-2 end-2 z-10 flex max-w-[60%] flex-wrap justify-end gap-1"
    >
      {overlays.map((overlay) => {
        const name = overlayName(overlay);
        const status = byId.get(overlay.id);
        const note = compareNote(status, m);
        const last = status?.entry.lastPrice ?? null;
        // A price that stopped being live is still shown, dimmed, with the note that says so.
        const shown = (note === null || note.stale) && overlay.visible ? last : null;
        return (
          <div
            key={overlay.id}
            className={cx(
              'pointer-events-auto inline-flex items-center gap-1 rounded-md border border-card-border bg-surface/95 px-2 py-0.5 text-caption text-text coarse:min-h-11',
              !overlay.visible && 'opacity-60',
            )}
          >
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: packedToCss(overlay.color) }}
            />
            <span className="max-w-[120px] truncate font-medium">{name}</span>
            <span className="max-w-[96px] truncate text-text-secondary">
              {SOURCE_DISPLAY_NAMES[overlay.market.source]}
            </span>
            {shown === null ? null : (
              <span className={cx('tabular-nums', note?.stale === true && 'text-text-tertiary')}>
                {formatPrice(PRICE_FORMAT_AUTO, shown)}
              </span>
            )}
            {note === null ? null : (
              <span className="text-text-tertiary" title={note.detail ?? undefined}>
                · {note.text}
              </span>
            )}
            <RetryButton name={name} note={note} status={status} />
            <button
              type="button"
              aria-label={
                overlay.visible
                  ? m.layout.compare.hideCompare(name)
                  : m.layout.compare.showCompare(name)
              }
              title={
                overlay.visible ? m.layout.compare.hideName(name) : m.layout.compare.showName(name)
              }
              onClick={() =>
                onCommand({ kind: 'set_visible', id: overlay.id, visible: !overlay.visible })
              }
              className={ICON_BUTTON}
            >
              {overlay.visible ? <Eye size={12} aria-hidden /> : <EyeOff size={12} aria-hidden />}
            </button>
            <button
              type="button"
              aria-label={m.layout.compare.removeCompare(name)}
              title={m.layout.compare.removeName(name)}
              onClick={() => onCommand({ kind: 'remove', id: overlay.id })}
              className={ICON_BUTTON}
            >
              <X size={12} aria-hidden />
            </button>
          </div>
        );
      })}
    </section>
  );
}

/** Toolbar button and popover for managing compare overlays on the active chart. */
export function ComparePopover({ statuses }: { readonly statuses: readonly CompareStatus[] }) {
  const m = useMessages();
  const c = m.layout.compare;
  const { session, state } = useLayoutSession();
  const picker = useSymbolPicker();
  const chart = activeChartOf(state);
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<SourceId>(chart?.market.source ?? 'binance');
  const [symbol, setSymbol] = useState('');
  const [error, setError] = useState<string | null>(null);
  const palette = comparePalette(useResolvedTheme());

  if (chart === null) return null;

  const canCompare = takesOverlays(chart.chartType, chart.market.source);
  const count = chart.overlays.length;
  const cannotCompareAxis = axisCannotCompare(chart.overlays, chart.scaleMode);
  const statusById = new Map(statuses.map((status) => [status.entry.id, status]));

  const addMarket = (market: MarketRef, title?: string): { ok: boolean; message?: string } => {
    // The theme's colours for a new line, as it is added: a colour chosen or stored stays.
    const outcome = session.addOverlay(chart.id, market, {
      ...(title === undefined ? {} : { title }),
      ...(palette === null ? {} : { palette }),
    });
    if (outcome.kind === 'added') return { ok: true };
    if (outcome.kind === 'main_market') {
      return { ok: false, message: c.alreadyMain };
    }
    return { ok: false, message: c.alreadyCompared };
  };

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const cleaned = symbol.trim();
    const parsed = MarketRef.safeParse({ source, symbol: cleaned });
    if (!parsed.success) {
      setError(c.enterSymbol);
      return;
    }
    const result = addMarket(parsed.data);
    if (!result.ok) {
      setError(result.message ?? c.couldNotAdd);
      return;
    }
    setSymbol('');
    setError(null);
  };

  const openSearchPicker = (targetChart: ChartConfig) => {
    setOpen(false);
    picker.open({
      purpose: 'add',
      target: c.pickerTarget,
      onPick: (result) => {
        const added = addMarket(
          result.market,
          result.symbol !== result.market.symbol ? result.symbol : undefined,
        );
        if (!added.ok) throw new Error(added.message ?? c.alreadyComparedShort);
      },
      isAdded: (market) => {
        const key = marketKey(market);
        const latest = activeChartOf(session.getState()) ?? targetChart;
        return (
          marketKey(latest.market) === key ||
          latest.overlays.some((overlay) => marketKey(overlay.market) === key)
        );
      },
    });
  };

  const setScale = (mode: PriceScaleMode) => session.setScaleMode(chart.id, mode);

  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setSource(chart.market.source);
          setError(null);
        }
      }}
    >
      <Popover.Trigger asChild>
        <ToolbarButton
          aria-label={c.buttonLabel}
          title={canCompare ? c.buttonLabel : c.disabledTitle}
          disabled={!canCompare && count === 0}
          className={cx(count > 0 && 'bg-selected')}
        >
          <GitCompareArrows size={16} aria-hidden className="text-text-secondary" />
          <span className="max-md:hidden">{c.button}</span>
          {count > 0 ? <span className="text-caption tabular-nums">{count}</span> : null}
        </ToolbarButton>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          side="bottom"
          sideOffset={6}
          collisionPadding={8}
          aria-label={c.buttonLabel}
          className="z-50 flex w-[min(340px,calc(100vw-16px))] flex-col gap-3 rounded-lg bg-surface p-3 shadow-float"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-body font-semibold text-text">{c.title}</p>
            <Button tone="quiet" onClick={() => openSearchPicker(chart)} disabled={!canCompare}>
              <Search size={14} aria-hidden />
              {m.common.search}
            </Button>
          </div>

          {canCompare ? (
            <form onSubmit={handleSubmit} className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={c.exchangeLabel}
                  value={source}
                  onChange={(event) => setSource(event.target.value as SourceId)}
                  className="h-8 rounded-md border border-card-border bg-surface px-2 text-caption text-text outline-none focus:border-selected-stroke coarse:h-11"
                >
                  {SOURCE_IDS.map((id) => (
                    <option key={id} value={id}>
                      {SOURCE_DISPLAY_NAMES[id]}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  aria-label={c.symbolLabel}
                  placeholder={c.symbolPlaceholder}
                  value={symbol}
                  onChange={(event) => {
                    setSymbol(event.target.value);
                    if (error !== null) setError(null);
                  }}
                  autoComplete="off"
                  className="h-8 min-w-0 flex-1 rounded-md border border-card-border bg-surface px-2 text-body text-text outline-none placeholder:text-text-tertiary focus:border-selected-stroke coarse:h-11"
                />
                <Button tone="prominent" submit>
                  {m.common.add}
                </Button>
              </div>
              {error === null ? null : <StatusMessage tone="error">{error}</StatusMessage>}
            </form>
          ) : (
            <p className="text-caption text-text-secondary">{c.unsupportedNote}</p>
          )}

          {cannotCompareAxis ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-card-border bg-card p-2 text-caption text-text-secondary">
              <p>{c.axisNote}</p>
              <div className="flex gap-1.5">
                <Button tone="plain" onClick={() => setScale('percent')}>
                  {m.chart.scales.labels.percent}
                </Button>
                <Button tone="plain" onClick={() => setScale('indexed_to_100')}>
                  {m.chart.scales.labels.indexed_to_100}
                </Button>
              </div>
            </div>
          ) : null}

          {count === 0 ? (
            <p className="text-caption text-text-tertiary">{c.empty}</p>
          ) : (
            <div className="flex flex-col gap-1">
              {chart.overlays.map((overlay) => {
                const name = overlayName(overlay);
                const status = statusById.get(overlay.id);
                const note = compareNote(status, m);
                return (
                  <div
                    key={overlay.id}
                    className="flex items-center gap-2 rounded-md border border-card-border bg-card px-2 py-1.5 coarse:min-h-11"
                  >
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: packedToCss(overlay.color) }}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body text-text">{name}</p>
                      <p
                        className="truncate text-caption text-text-tertiary"
                        title={note?.detail ?? undefined}
                      >
                        {SOURCE_DISPLAY_NAMES[overlay.market.source]}
                        {note === null ? '' : ` · ${note.text}`}
                      </p>
                    </div>
                    <RetryButton name={name} note={note} status={status} />
                    <select
                      aria-label={c.scaleFor(name)}
                      value={overlay.scale.kind}
                      onChange={(event) => {
                        const kind = event.target.value;
                        if (!isScaleKind(kind)) return;
                        session.editOverlay(chart.id, {
                          kind: 'set_scale',
                          id: overlay.id,
                          choice: { kind },
                        });
                      }}
                      className="h-7 shrink-0 rounded-md border border-card-border bg-surface px-1 text-caption text-text-secondary outline-none focus:border-selected-stroke coarse:h-11"
                    >
                      {SCALE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {c.scales[kind]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={overlay.visible ? c.hideName(name) : c.showName(name)}
                      onClick={() =>
                        session.editOverlay(chart.id, {
                          kind: 'set_visible',
                          id: overlay.id,
                          visible: !overlay.visible,
                        })
                      }
                      className="flex size-7 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
                    >
                      {overlay.visible ? (
                        <Eye size={14} aria-hidden />
                      ) : (
                        <EyeOff size={14} aria-hidden />
                      )}
                    </button>
                    <button
                      type="button"
                      aria-label={c.removeName(name)}
                      onClick={() =>
                        session.editOverlay(chart.id, { kind: 'remove', id: overlay.id })
                      }
                      className="flex size-7 items-center justify-center rounded text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
                    >
                      <Trash2 size={14} aria-hidden />
                    </button>
                  </div>
                );
              })}
              <p className="text-caption text-text-tertiary">{c.scaleHelp}</p>
              {count > 1 ? (
                <div className="mt-1 flex justify-end">
                  <Button
                    tone="quiet"
                    onClick={() => session.editOverlay(chart.id, { kind: 'remove_all' })}
                  >
                    {c.removeAll}
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

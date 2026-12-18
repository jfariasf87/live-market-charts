// Ported from DegenView src/ui/pine/style_view.rs (`show`, `row_view`, `icon`) (GPL-3.0-only).
// The Style tab: one row per output the script draws, with its eye and, where the script uses one
// fixed colour or width, a colour well and a width stepper. A row the user changed shows a revert
// button. Stateless: it reads the choices and hands up the next ones.
import type { StyleKind, StyleOverrides, StyleRow } from '@md/protocol/pine';
import {
  ChartColumn,
  ChartLine,
  Eye,
  EyeOff,
  Minus,
  Paintbrush,
  Plus,
  RectangleHorizontal,
  SquareDashed,
  Triangle,
  Undo2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { packedColor, wellColor } from './inputs.ts';
import {
  cleared,
  colorOf,
  hasChanges,
  hasPerBarRows,
  hex,
  isHidden,
  rowId,
  setting,
  WIDTHS,
  widthOf,
} from './style.ts';

export interface StylePageProps {
  readonly rows: readonly StyleRow[];
  readonly style: StyleOverrides;
  readonly onChange: (next: StyleOverrides) => void;
}

function KindIcon({ kind }: { readonly kind: StyleKind }) {
  switch (kind) {
    case 'plot':
      return <ChartLine size={14} aria-hidden />;
    case 'hline':
      return <Minus size={14} aria-hidden />;
    case 'fill':
      return <RectangleHorizontal size={14} aria-hidden />;
    case 'marker':
      return <Triangle size={14} aria-hidden />;
    case 'candle':
    case 'candlewick':
    case 'candleborder':
      return <ChartColumn size={14} aria-hidden />;
    case 'bgcolor':
      return <SquareDashed size={14} aria-hidden />;
    case 'barcolor':
      return <Paintbrush size={14} aria-hidden />;
  }
}

function IconButton({
  label,
  disabled = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text disabled:opacity-50 disabled:hover:bg-transparent coarse:size-11"
    >
      {children}
    </button>
  );
}

/** One output's row. */
function Row({ row, style, onChange }: { readonly row: StyleRow } & Omit<StylePageProps, 'rows'>) {
  const m = useMessages();
  const s = m.pineSettings.style;
  const { kind, outputId, title, defaultColor, defaultWidth } = row;
  const hidden = isHidden(style, kind, outputId);
  return (
    <div className="flex h-9 items-center gap-2.5 px-3 coarse:h-12">
      <span className="text-text-secondary">
        <KindIcon kind={kind} />
      </span>
      <span className={cx('min-w-0 flex-1 truncate font-medium', hidden && 'text-text-tertiary')}>
        {title}
      </span>
      {defaultWidth === null ? null : (
        <WidthStepper
          row={row}
          width={widthOf(style, kind, outputId) ?? defaultWidth}
          hidden={hidden}
          style={style}
          onChange={onChange}
        />
      )}
      {defaultColor === null ? null : (
        <input
          type="color"
          aria-label={s.colorAria(title)}
          disabled={hidden}
          value={wellColor(colorOf(style, kind, outputId) ?? defaultColor)}
          onChange={(event) => {
            const current = colorOf(style, kind, outputId) ?? defaultColor;
            const rgba = packedColor(event.target.value, current & 0xff);
            onChange(
              setting(style, kind, outputId, 'color', rgba === defaultColor ? null : hex(rgba)),
            );
          }}
          className="h-[22px] w-8 cursor-pointer rounded-md border border-card-border bg-well p-0.5 disabled:opacity-50 coarse:h-11 coarse:w-14"
        />
      )}
      <IconButton
        label={hidden ? s.show(title) : s.hide(title)}
        onClick={() => onChange(setting(style, kind, outputId, 'visible', hidden ? null : 'false'))}
      >
        {hidden ? <EyeOff size={15} aria-hidden /> : <Eye size={15} aria-hidden />}
      </IconButton>
      {hasChanges(style, row) ? (
        <IconButton label={s.revert(title)} onClick={() => onChange(cleared(style, row))}>
          <Undo2 size={15} aria-hidden />
        </IconButton>
      ) : (
        <span aria-hidden className="size-7 shrink-0 coarse:size-11" />
      )}
    </div>
  );
}

/** A line's width, 1 to 10, with its stepper. */
function WidthStepper({
  row,
  width,
  hidden,
  style,
  onChange,
}: {
  readonly row: StyleRow;
  readonly width: number;
  readonly hidden: boolean;
  readonly style: StyleOverrides;
  readonly onChange: (next: StyleOverrides) => void;
}) {
  const m = useMessages();
  const s = m.pineSettings.style;
  const set = (next: number) =>
    onChange(
      setting(
        style,
        row.kind,
        row.outputId,
        'width',
        next === row.defaultWidth ? null : String(next),
      ),
    );
  return (
    <span title={s.lineWidthTitle} className="flex items-center gap-1">
      <span className="w-5 text-end text-text-secondary">{width}</span>
      <IconButton
        label={s.thinner(row.title)}
        disabled={hidden || width <= WIDTHS.min}
        onClick={() => set(Math.max(width - 1, WIDTHS.min))}
      >
        <Minus size={12} aria-hidden />
      </IconButton>
      <IconButton
        label={s.thicker(row.title)}
        disabled={hidden || width >= WIDTHS.max}
        onClick={() => set(Math.min(width + 1, WIDTHS.max))}
      >
        <Plus size={12} aria-hidden />
      </IconButton>
    </span>
  );
}

/** The Style tab. */
export function StylePage({ rows, style, onChange }: StylePageProps) {
  const m = useMessages();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-col divide-y divide-separator rounded-card border border-card-border bg-card">
        {rows.map((row) => (
          <Row key={rowId(row)} row={row} style={style} onChange={onChange} />
        ))}
      </div>
      {hasPerBarRows(rows) ? (
        <p className="px-1 text-caption text-text-tertiary">{m.pineSettings.style.perBarNote}</p>
      ) : null}
    </div>
  );
}

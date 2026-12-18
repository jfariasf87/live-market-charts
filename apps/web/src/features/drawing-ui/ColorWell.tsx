// Ported from DegenView src/ui/kit/form.rs (`color_well`) (GPL-3.0-only).
// A colour well: a swatch of the colour that opens a panel of swatches, an opacity slider and the
// system's own picker for any other colour. Colours are data here, so the swatches are coloured;
// the well itself is a flat button. Each pick is one change, so a drag of the slider is a burst of
// restyles the history keeps as one step.
import { packedCss } from '@md/chart/theme';
import { withAlpha } from '@md/core/drawing/style';
import type { PackedColor } from '@md/protocol/base';
import { Popover } from 'radix-ui';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';

/** The swatches offered: the greys, then the Charting Library's hues. */
export const SWATCHES: readonly PackedColor[] = [
  0xffffffff, 0xd1d4dcff, 0xb2b5beff, 0x9598a1ff, 0x787b86ff, 0x5d606bff, 0x434651ff, 0x2a2e39ff,
  0x131722ff, 0x000000ff, 0xf23645ff, 0xff9800ff, 0xffeb3bff, 0x4caf50ff, 0x089981ff, 0x00bcd4ff,
  0x2962ffff, 0x673ab7ff, 0x9c27b0ff, 0xe91e63ff,
];

/** `#rrggbb` of a packed colour, for the system picker. */
export function hexOf(color: PackedColor): string {
  return `#${(color >>> 8).toString(16).padStart(6, '0')}`;
}

/** The packed colour of `#rrggbb` at `alpha` (0–255); `null` for anything else. */
export function packedOf(hex: string, alpha: number): PackedColor | null {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (match === null) return null;
  return ((Number.parseInt(match[1] ?? '0', 16) << 8) | (alpha & 0xff)) >>> 0;
}

export interface ColorWellProps {
  /** What the colour is of: "Line color". */
  readonly label: string;
  readonly color: PackedColor;
  readonly onChange: (color: PackedColor) => void;
  readonly className?: string;
}

/** A colour well. */
export function ColorWell({ label, color, onChange, className }: ColorWellProps) {
  const m = useMessages();
  const alpha = color & 0xff;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className={cx(
            'flex h-7 w-8 shrink-0 items-center justify-center rounded-md hover:bg-hover coarse:size-11',
            className,
          )}
        >
          <span
            aria-hidden
            className="size-4 rounded-[4px] border border-card-border"
            style={{ background: packedCss(color) }}
          />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label={label}
          className="z-50 flex w-max flex-col gap-2 rounded-lg bg-surface p-2 shadow-float"
        >
          <div className="grid grid-cols-10 gap-1">
            {SWATCHES.map((swatch) => {
              const picked = withAlpha(swatch, alpha);
              return (
                <button
                  key={swatch}
                  type="button"
                  aria-label={hexOf(swatch)}
                  aria-pressed={color >>> 8 === swatch >>> 8}
                  onClick={() => onChange(picked)}
                  className={cx(
                    'size-5 rounded-[4px] border border-card-border coarse:size-8',
                    color >>> 8 === swatch >>> 8 &&
                      'ring-2 ring-text ring-offset-1 ring-offset-surface',
                  )}
                  style={{ background: packedCss(swatch) }}
                />
              );
            })}
          </div>
          <label className="flex items-center gap-2 text-caption text-text-secondary">
            {m.drawing.colorWell.opacity}
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round((alpha / 255) * 100)}
              aria-label={m.drawing.colorWell.opacityLabel(label)}
              onChange={(event) =>
                onChange(withAlpha(color, Math.round((Number(event.target.value) / 100) * 255)))
              }
              className="flex-1 accent-current"
            />
            <span className="w-8 text-end">{Math.round((alpha / 255) * 100)}%</span>
          </label>
          <label className="flex items-center gap-2 text-caption text-text-secondary">
            {m.drawing.colorWell.other}
            <input
              type="color"
              value={hexOf(color)}
              aria-label={m.drawing.colorWell.otherLabel(label)}
              onChange={(event) => {
                const picked = packedOf(event.target.value, alpha);
                if (picked !== null) onChange(picked);
              }}
              className="h-6 w-10 cursor-pointer rounded border border-card-border bg-transparent coarse:h-11 coarse:w-14"
            />
          </label>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

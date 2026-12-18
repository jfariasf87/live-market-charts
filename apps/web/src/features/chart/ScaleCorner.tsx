// Ported from DegenView src/ui/chart/scale_menu.rs (`show`, `menu`) (GPL-3.0-only).
// The price-scale button in the corner where the price axis meets the time axis, and its menu:
// Regular, Percent, Indexed to 100 and Logarithmic, the chart's own checked, with the shortcuts in
// the muted slot. Its glyph is in the primary ink while the mode is not Regular (a control, so no
// accent colour). On a touch screen its target reaches 44 px around the 20 px glyph.

import type { Rect } from '@md/chart/api';
import { isApplePlatform } from '@md/chart/interaction';
import { PRICE_SCALE_MODES, type PriceScaleMode } from '@md/protocol/layout';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { Menu } from '../../ui/Menu.tsx';
import { Choice, Choices, PriceScaleIcon } from './controls.tsx';
import { scaleTooltip, shortcutLabel, waitingForPrices } from './scale.ts';

export interface ScaleCornerProps {
  /** Where the button sits, in the chart host's CSS pixels. */
  readonly place: Rect;
  readonly mode: PriceScaleMode;
  /** Whether the frame is drawn on a logarithmic map (`PriceMap.logarithmic`). */
  readonly logarithmicDrawn: boolean;
  readonly onPick: (mode: PriceScaleMode) => void;
}

/** The corner button and its menu. */
export function ScaleCorner({ place, mode, logarithmicDrawn, onPick }: ScaleCornerProps) {
  const m = useMessages();
  const apple = isApplePlatform(globalThis.navigator?.platform ?? '');
  const tooltip = scaleTooltip(mode, logarithmicDrawn, m);
  return (
    <Menu
      align="end"
      side="top"
      trigger={
        <button
          type="button"
          aria-label={tooltip}
          title={tooltip}
          style={{ left: place.x, top: place.y, width: place.width, height: place.height }}
          className={cx(
            'absolute flex items-center justify-center rounded-[5px] hover:bg-hover data-[state=open]:bg-selected',
            "coarse:before:absolute coarse:before:-inset-3 coarse:before:content-['']",
            mode === 'regular' ? 'text-text-secondary' : 'text-text',
          )}
        >
          <PriceScaleIcon size={Math.round(place.width * 0.66)} />
        </button>
      }
    >
      <Choices value={mode} onChange={onPick} options={PRICE_SCALE_MODES}>
        {PRICE_SCALE_MODES.map((each) => (
          <Choice
            key={each}
            value={each}
            label={m.chart.scales.labels[each]}
            detail={shortcutLabel(each, apple)}
            title={
              each === 'logarithmic' && waitingForPrices(mode, logarithmicDrawn)
                ? m.chart.scales.logNeedsPositive
                : undefined
            }
          />
        ))}
      </Choices>
    </Menu>
  );
}

// Ported from DegenView src/ui/paper/chart_trading.rs (`position_pill`, `order_pill`, `order_tint`,
// `marker_price`) (GPL-3.0-only).
// Paper trading on the charts: a rule and a tag at each open position's entry and at each working
// order's price, on every chart of that market, on the chart's own price scale. The charts are the
// page's engines, met as `createChart` makes them (`withPaperLines`); the markers are a layer of
// each, in the paper-trading slot between the crosshair and the navigation buttons
// (chart-canvas.md's Layering). They show what is there; orders are changed from the panel.
// DegenView tints a resting entry in its accent colour; this app has none (never blue), so an
// entry takes its side's colour, as a position does.
import { type Ctx2D, type FrameState, LAYERS, type Layer } from '@md/chart/api';
import type { ChartEngine } from '@md/chart/engine';
import { crisp, withOpacity } from '@md/chart/theme';
import { marketKey } from '@md/core/market/instrument';
import { price, quantity, signedMoney } from '@md/core/paper/format';
import { positionSide, remainingQuantity } from '@md/core/paper/types';
import type { PaperAccountState, PaperOrder } from '@md/protocol/paper';
import { en, type Messages } from '../../i18n/en.ts';
import type { MakeChart } from '../chart/ChartView.tsx';

/** One marker: where, in which colour, and what its tag says. */
export interface PaperLine {
  /** The market's `marketKey`. */
  readonly market: string;
  readonly price: number;
  readonly tone: 'up' | 'down';
  /** Orders are dashed; a position's entry is solid. */
  readonly dashed: boolean;
  readonly label: string;
}

/** The price an order's marker sits at: a stop-limit at its stop until it triggers, then its limit. */
export function markerPrice(order: PaperOrder): number | undefined {
  switch (order.type) {
    case 'limit':
      return order.limitPrice;
    case 'stop':
      return order.stopPrice;
    case 'stop_limit':
      return order.stopTriggered ? order.limitPrice : order.stopPrice;
    case 'market':
      return undefined;
  }
}

/** The markers of an account, as its settings ask: positions, working orders, or both. */
export function paperLines(state: PaperAccountState, m: Messages = en): PaperLine[] {
  const { settings, currency } = state.account;
  const t = m.paper.tables;
  const lines: PaperLine[] = [];
  if (settings.showPositionsOnChart) {
    for (const position of state.positions) {
      const { instrument } = position;
      const side = positionSide(position);
      const size = quantity(Math.abs(position.signedQuantity), instrument);
      const entry = price(position.averageEntryPrice, instrument);
      const pnl =
        position.unrealizedPnl === undefined
          ? ''
          : `  ${signedMoney(position.unrealizedPnl, currency)}`;
      lines.push({
        market: marketKey(instrument.market),
        price: position.averageEntryPrice,
        tone: side === 'long' ? 'up' : 'down',
        dashed: false,
        label: `${t.positionSideBadge[side]} ${size} @ ${entry}${pnl}`,
      });
    }
  }
  if (settings.showOrdersOnChart) {
    for (const order of state.openOrders) {
      const at = markerPrice(order);
      if (at === undefined) continue;
      const { instrument } = order;
      const tag =
        order.role === 'entry' ? t.orderTypeBadge[order.type] : t.orderRoleBadge[order.role];
      let tone: PaperLine['tone'] = order.side === 'buy' ? 'up' : 'down';
      if (order.role === 'take_profit') tone = 'up';
      if (order.role === 'stop_loss') tone = 'down';
      lines.push({
        market: marketKey(instrument.market),
        price: at,
        tone,
        dashed: true,
        label: `${tag} ${t.orderSideBadge[order.side]} ${quantity(remainingQuantity(order), instrument)} @ ${price(at, instrument)}`,
      });
    }
  }
  return lines;
}

const LAYER_ID = 'paper-markers';
/** The tag's height, its padding and its gap from the plot's left edge (`PILL_HEIGHT`, `PILL_MARGIN`). */
const TAG_HEIGHT = 18;
const TAG_PADDING = 6;
const TAG_MARGIN = 8;

function paintLine(ctx: Ctx2D, frame: FrameState, line: PaperLine): void {
  const { plot, theme, size } = frame;
  const y = frame.projection.y(line.price);
  if (!Number.isFinite(y) || y < plot.y || y > plot.y + plot.height) return;
  const color = line.tone === 'up' ? theme.up : theme.down;
  const rule = crisp(y, 1, size.dpr);
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.setLineDash(line.dashed ? [6, 4] : []);
  ctx.beginPath();
  ctx.moveTo(plot.x, rule);
  ctx.lineTo(plot.x + plot.width, rule);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.font = theme.priceFont;
  const width = ctx.measureText(line.label).width + TAG_PADDING * 2;
  const top = Math.min(Math.max(y - TAG_HEIGHT / 2, plot.y), plot.y + plot.height - TAG_HEIGHT);
  ctx.fillStyle = withOpacity(color, 0.16);
  ctx.beginPath();
  ctx.rect(plot.x + TAG_MARGIN, top, width, TAG_HEIGHT);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(line.label, plot.x + TAG_MARGIN + TAG_PADDING, top + TAG_HEIGHT / 2);
  ctx.restore();
}

/** The layer that paints `lines` of the market a chart shows. */
function markersLayer(lines: readonly PaperLine[]): Layer {
  return {
    id: LAYER_ID,
    canvas: LAYERS.crosshair.canvas,
    order: LAYERS.crosshair.order + 50,
    reads: ['layout', 'theme', 'look', 'view'],
    paint(ctx, frame) {
      if (frame.market === null || frame.scale === null) return;
      const shown = marketKey(frame.market.market);
      ctx.save();
      ctx.beginPath();
      ctx.rect(frame.plot.x, frame.plot.y, frame.plot.width, frame.plot.height);
      ctx.clip();
      for (const line of lines) {
        if (line.market === shown) paintLine(ctx, frame, line);
      }
      ctx.restore();
    },
  };
}

/** The charts of the page, by the element each fills, and the markers they show. */
const charts = new Map<HTMLElement, ChartEngine>();
let shown: readonly PaperLine[] = [];

function mark(engine: ChartEngine): void {
  engine.removeLayer(LAYER_ID);
  engine.addLayer(markersLayer(shown));
}

/** Shows `lines` on every chart of the page, each on the charts of its market. */
export function showPaperLines(lines: readonly PaperLine[]): void {
  shown = lines;
  for (const [host, engine] of charts) {
    // A chart whose element left the page is gone.
    if (host.isConnected) mark(engine);
    else charts.delete(host);
  }
}

const wrapped = new WeakMap<MakeChart, MakeChart>();

/**
 * `make`, also giving each chart it makes the paper markers. The same `make` always gives the same
 * function, so a page that wraps on every render keeps its charts.
 */
export function withPaperLines(make: MakeChart): MakeChart {
  const held = wrapped.get(make);
  if (held !== undefined) return held;
  const wrapper: MakeChart = (host, options) => {
    const engine = make(host, options);
    charts.set(host, engine);
    mark(engine);
    return engine;
  };
  wrapped.set(make, wrapper);
  return wrapper;
}

// A chart only looked at (`InteractionOptions.look`), as a room's viewer has it: the crosshair under
// a mouse or a pen hovering or a finger held still, and no input that changes the chart.
import { describe, expect, it } from 'vitest';
import { CLICK_DISTANCE, VALUES_HOLD_MS } from './gestures.ts';
import { Rig } from './testing.ts';

/** A point in the middle of the rig's plot, `dx` to the right. */
function inPlot(rig: Rig, dx = 0): { x: number; y: number } {
  const { plot } = rig.frame();
  return { x: plot.x + plot.width / 2 + dx, y: plot.y + plot.height / 2 };
}

describe('a chart only looked at', () => {
  it('shows the crosshair under a hovering mouse and takes it away when it leaves', () => {
    const rig = new Rig({ look: true });
    const at = inPlot(rig);
    rig.send('move', at);
    expect(rig.frame().pointer).toMatchObject({ x: at.x, y: at.y, holding: false });
    expect(rig.events('crosshairMoved').at(-1)?.position).not.toBeNull();
    rig.send('leave', { x: -10, y: -10 });
    expect(rig.frame().pointer).toBeNull();
  });

  it('moves nothing under a mouse drag, the wheel, a pinch or a double click', () => {
    const rig = new Rig({ look: true });
    const before = rig.engine.viewport;
    const at = inPlot(rig);
    rig.drag(at, 200, 80);
    rig.wheel(at, 0, 300);
    rig.wheel(at, 0, -300, true);
    rig.wheel(at, 400, 0);
    rig.interaction.trackpadPinch(at.x, at.y, 1, 2);
    rig.press(at);
    rig.release(at);
    rig.press(at);
    rig.release(at);
    rig.drag({ x: rig.frame().plot.x + rig.frame().plot.width + 20, y: at.y }, 0, 120);
    expect(rig.engine.viewport).toEqual(before);
    // The crosshair still follows the mouse that moved.
    expect(rig.frame().pointer).not.toBeNull();
    // A mouse held still only hovers: no hold, nothing for the page to keep its scroll from.
    rig.press(at);
    rig.advance(VALUES_HOLD_MS * 2);
    expect(rig.frame().pointer).toMatchObject({ x: at.x, y: at.y, holding: false });
    expect(rig.interaction.holding()).toBe(false);
    rig.release(at);
  });

  it('shows the crosshair under a finger held still, follows it, and lifts with it', () => {
    const rig = new Rig({ look: true });
    const before = rig.engine.viewport;
    const at = inPlot(rig);
    rig.press(at, { kind: 'touch' });
    rig.advance(VALUES_HOLD_MS - 20);
    expect(rig.frame().pointer).toBeNull();
    expect(rig.interaction.holding()).toBe(false);
    rig.advance(20);
    expect(rig.frame().pointer).toMatchObject({ x: at.x, y: at.y, coarse: true, holding: true });
    expect(rig.interaction.holding()).toBe(true);
    const to = inPlot(rig, 120);
    rig.dragTo(at, to, { kind: 'touch' });
    expect(rig.frame().pointer).toMatchObject({ x: to.x, y: to.y, holding: true });
    expect(rig.engine.viewport).toEqual(before);
    rig.release(to, { kind: 'touch' });
    expect(rig.frame().pointer).toBeNull();
    expect(rig.interaction.holding()).toBe(false);
  });

  it('shows nothing for a tap, a swipe or a second finger: those are the page’s', () => {
    const rig = new Rig({ look: true });
    const before = rig.engine.viewport;
    const at = inPlot(rig);
    // A tap.
    rig.press(at, { kind: 'touch' });
    rig.release(at, { kind: 'touch' });
    rig.advance(VALUES_HOLD_MS * 2);
    expect(rig.frame().pointer).toBeNull();
    // A swipe that moves before it is held.
    rig.press(at, { kind: 'touch' });
    rig.dragTo(at, inPlot(rig, CLICK_DISTANCE + 4), { kind: 'touch' });
    rig.advance(VALUES_HOLD_MS * 2);
    expect(rig.frame().pointer).toBeNull();
    expect(rig.interaction.holding()).toBe(false);
    rig.release(inPlot(rig, CLICK_DISTANCE + 4), { kind: 'touch' });
    // A second finger held still beside a first.
    rig.press(at, { kind: 'touch', id: 11, isPrimary: false });
    rig.advance(VALUES_HOLD_MS * 2);
    expect(rig.frame().pointer).toBeNull();
    // A press that the browser cancels (it scrolled) before it is held.
    rig.press(at, { kind: 'touch' });
    rig.send('cancel', at, { kind: 'touch' });
    rig.advance(VALUES_HOLD_MS * 2);
    expect(rig.frame().pointer).toBeNull();
    expect(rig.engine.viewport).toEqual(before);
  });

  it('lets a pen held still show the crosshair, and goes back to its hover as it lifts', () => {
    const rig = new Rig({ look: true });
    const at = inPlot(rig);
    rig.send('move', at, { kind: 'pen' });
    expect(rig.frame().pointer).toMatchObject({ holding: false });
    rig.press(at, { kind: 'pen' });
    rig.advance(VALUES_HOLD_MS);
    expect(rig.frame().pointer).toMatchObject({ holding: true });
    rig.release(at, { kind: 'pen' });
    expect(rig.frame().pointer).toMatchObject({ x: at.x, y: at.y, holding: false });
  });

  it('ends a held finger when the window loses focus', () => {
    const rig = new Rig({ look: true });
    const at = inPlot(rig);
    rig.press(at, { kind: 'touch' });
    rig.advance(VALUES_HOLD_MS);
    expect(rig.interaction.holding()).toBe(true);
    rig.interaction.blur();
    expect(rig.interaction.holding()).toBe(false);
    expect(rig.frame().pointer).toBeNull();
  });

  it('has none of the chart’s buttons, no tooltip, and no drag cursor on the axes', () => {
    const looked = new Rig({ look: true });
    const full = new Rig();
    expect(looked.engine.layers.layersOf('overlay').length).toBeLessThan(
      full.engine.layers.layersOf('overlay').length,
    );
    const { plot } = looked.frame();
    // Over the price axis, which a full chart drags.
    looked.send('move', { x: plot.x + plot.width + 10, y: plot.y + plot.height / 2 });
    expect(looked.interaction.cursor()).toBe('default');
    expect(looked.interaction.tooltip()).toBeNull();
    looked.send('move', inPlot(looked));
    expect(looked.interaction.cursor()).not.toBe('default');
  });
});

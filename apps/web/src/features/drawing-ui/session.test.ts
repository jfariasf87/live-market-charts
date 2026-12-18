// The market's drawings as the session reads, applies and saves them: nothing before they are read,
// a save after the changes stop, one save at a time, a newer set on the server taken in with the
// changes applied again to it, and a failure kept with what failed to go.
import type { MarketRef } from '@md/protocol/base';
import type {
  Drawing,
  MarketDrawings,
  ReplaceDrawingsBody,
  StoredDrawing,
} from '@md/protocol/drawing';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../api/client.ts';
import { problemOf } from '../../app/testing.tsx';
import { type DrawingStep, UndoHistory } from './history.ts';
import { DrawingSession, SAVE_DELAY } from './session.ts';

const MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const T0 = 1_700_000_000_000;

function line(id: string, price: number): Drawing {
  return {
    id,
    tool: 'trend_line',
    anchors: [
      { time: T0, price },
      { time: T0 + 3_600_000, price: price + 10 },
    ],
  };
}

/** A server's drawings route, held in memory, and a timer the test moves. */
function rig(start: readonly StoredDrawing[] = []) {
  const server = {
    set: { market: MARKET, revision: 1, drawings: [...start] } as MarketDrawings,
    puts: [] as ReplaceDrawingsBody[],
    loads: 0,
    failPut: null as 'storage_unavailable' | null,
    /** A write that waits until the test lets it go. */
    holdPut: false,
    held: [] as (() => void)[],
  };
  const timers: { at: number; run: () => void; cancelled: boolean }[] = [];
  let now = 0;
  const history = new UndoHistory<DrawingStep>();
  const failure = (code: 'revision_conflict' | 'storage_unavailable') =>
    new ApiFailure('problem', problemOf(code).title, problemOf(code));
  const session = new DrawingSession({
    market: MARKET,
    load: async () => {
      server.loads += 1;
      return structuredClone(server.set);
    },
    save: async (body) => {
      server.puts.push(structuredClone(body));
      if (server.holdPut) await new Promise<void>((resolve) => server.held.push(resolve));
      if (server.failPut !== null) throw failure(server.failPut);
      if (body.revision !== server.set.revision) throw failure('revision_conflict');
      server.set = { market: body.market, revision: body.revision + 1, drawings: body.drawings };
      return structuredClone(server.set);
    },
    history,
    now: () => now,
    timer: (ms, run) => {
      const timer = { at: now + ms, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
  });
  const advance = async (ms: number) => {
    now += ms;
    for (const timer of timers) {
      if (!timer.cancelled && timer.at <= now) {
        timer.cancelled = true;
        timer.run();
      }
    }
    for (let round = 0; round < 10; round += 1) await Promise.resolve();
  };
  const ids = () => session.drawings.map((row) => row.id);
  return { server, session, history, advance, ids };
}

describe('the drawing session', () => {
  it('applies nothing before the set is read, then shows it', async () => {
    const { session, server, ids } = rig([line('a', 100)]);
    expect(session.getState().phase).toBe('loading');
    expect(session.apply([{ kind: 'create', drawing: line('b', 200), index: 0 }])).toBe(false);
    await session.start();
    expect(session.getState().phase).toBe('ready');
    expect(ids()).toEqual(['a']);
    expect(server.loads).toBe(1);
  });

  it('hands the chart nothing until the set is read, and every change after at once', async () => {
    const { session } = rig([line('a', 100)]);
    const shown: string[][] = [];
    const chart = {
      setDrawings: (list: readonly StoredDrawing[]) => shown.push(list.map((row) => row.id)),
      on: () => () => {},
    };
    session.bind(chart as never);
    expect(shown).toEqual([[]]);
    await session.start();
    expect(shown.at(-1)).toEqual(['a']);
    session.apply([{ kind: 'create', drawing: line('b', 200), index: 1 }]);
    expect(shown.at(-1)).toEqual(['a', 'b']);
  });

  it('saves once the changes stop, with the revision it read', async () => {
    const { session, server, advance } = rig();
    await session.start();
    session.apply([{ kind: 'create', drawing: line('a', 100), index: 0 }]);
    expect(session.getState().save).toBe('waiting');
    await advance(SAVE_DELAY - 1);
    session.apply([{ kind: 'create', drawing: line('b', 200), index: 1 }]);
    await advance(SAVE_DELAY - 1);
    expect(server.puts, 'nothing while changes keep coming').toEqual([]);
    await advance(1);
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0]?.revision).toBe(1);
    expect(server.puts[0]?.drawings.map((row) => row.id)).toEqual(['a', 'b']);
    expect(server.set.revision).toBe(2);
    expect(session.getState().save).toBe('saved');
    // The next save carries the revision the last one left.
    session.apply([{ kind: 'delete', drawing: line('a', 100), index: 0 }]);
    await advance(SAVE_DELAY);
    expect(server.puts[1]?.revision).toBe(2);
    expect(server.set.drawings.map((row) => row.id)).toEqual(['b']);
  });

  it('applies its changes again to a set written elsewhere since it was read', async () => {
    const { session, server, advance, ids } = rig([line('a', 100)]);
    await session.start();
    // Another tab adds a line and saves first.
    server.set = { ...server.set, revision: 2, drawings: [line('a', 100), line('x', 300)] };
    session.apply([{ kind: 'create', drawing: line('b', 200), index: 1 }]);
    await advance(SAVE_DELAY);
    expect(
      server.puts.map((put) => put.revision),
      'refused, then sent on the newer set',
    ).toEqual([1, 2]);
    expect(server.set.drawings.map((row) => row.id).sort()).toEqual(['a', 'b', 'x']);
    expect(ids().sort(), 'the chart shows theirs and ours').toEqual(['a', 'b', 'x']);
    expect(session.getState().save).toBe('saved');
  });

  it('says a save failed, keeps what failed to go, and sends it on Try again', async () => {
    const { session, server, advance } = rig();
    await session.start();
    server.failPut = 'storage_unavailable';
    session.apply([{ kind: 'create', drawing: line('a', 100), index: 0 }]);
    await advance(SAVE_DELAY);
    expect(session.getState().save).toBe('failed');
    expect(session.getState().saveError).toBe(problemOf('storage_unavailable').title);
    expect(session.drawings, 'the change stays on the chart').toHaveLength(1);
    server.failPut = null;
    session.retrySave();
    await advance(0);
    expect(session.getState().save).toBe('saved');
    expect(server.set.drawings).toHaveLength(1);
  });

  it('sends one save at a time; a change made meanwhile goes after it', async () => {
    const { session, server, advance } = rig();
    await session.start();
    server.holdPut = true;
    session.apply([{ kind: 'create', drawing: line('a', 100), index: 0 }]);
    await advance(SAVE_DELAY);
    expect(session.getState().save).toBe('saving');
    session.apply([{ kind: 'create', drawing: line('b', 200), index: 1 }]);
    await advance(SAVE_DELAY);
    expect(server.puts, 'the second waits for the first').toHaveLength(1);
    server.holdPut = false;
    for (const release of server.held.splice(0)) release();
    await advance(0);
    expect(server.puts).toHaveLength(2);
    expect(server.puts[1]?.revision).toBe(2);
    expect(server.set.drawings.map((row) => row.id)).toEqual(['a', 'b']);
    expect(session.getState().save).toBe('saved');
  });

  it('saves what waits when it goes, and hears nothing after', async () => {
    const { session, server, advance } = rig();
    await session.start();
    session.apply([{ kind: 'create', drawing: line('a', 100), index: 0 }]);
    let heard = 0;
    session.subscribe(() => {
      heard += 1;
    });
    session.dispose();
    await advance(0);
    expect(server.puts).toHaveLength(1);
    expect(heard).toBe(0);
  });

  it('says the set did not load, and reads it on Try again', async () => {
    let fail = true;
    const session = new DrawingSession({
      market: MARKET,
      load: async () => {
        if (fail) throw new ApiFailure('network', 'The server could not be reached.');
        return { market: MARKET, revision: 0, drawings: [] };
      },
      save: async (body) => ({ ...body, revision: body.revision + 1 }),
      history: new UndoHistory(),
      now: () => 0,
      timer: () => () => {},
    });
    await session.start();
    expect(session.getState()).toMatchObject({
      phase: 'failed',
      loadError: 'The server can’t be reached. Check the connection and try again.',
    });
    fail = false;
    await session.start();
    expect(session.getState().phase).toBe('ready');
  });

  it('placing_a_drawing_while_everything_is_hidden_shows_everything_again', async () => {
    const { session } = rig([line('a', 100)]);
    await session.start();
    const shown: StoredDrawing[][] = [];
    session.bind({
      setDrawings: (list: readonly StoredDrawing[]) => shown.push([...list]),
      on: () => () => {},
    } as never);
    session.setHideAll(true);
    expect(shown.at(-1)?.every((row) => (row as Drawing).hidden === true)).toBe(true);
    expect(
      (session.drawings[0] as Drawing | undefined)?.hidden,
      'a view: the drawing is not changed',
    ).toBeUndefined();
    session.apply([{ kind: 'create', drawing: line('b', 200), index: 1 }]);
    expect(
      session.getState().hideAll,
      'or the new drawing would be invisible and unreachable',
    ).toBe(false);
    expect(shown.at(-1)?.some((row) => (row as Drawing).hidden === true)).toBe(false);
    // A drawing shown hidden is shown as stored again; nothing else reveals them.
    session.setHideAll(true);
    session.apply([{ kind: 'lock', id: 'a', locked: true, previous: false }]);
    expect(session.getState().hideAll).toBe(true);
  });

  it('shows a working copy in place of the drawing, and the drawing again after', async () => {
    const { session } = rig([line('a', 100)]);
    await session.start();
    const shown: StoredDrawing[][] = [];
    session.bind({
      setDrawings: (list: readonly StoredDrawing[]) => shown.push([...list]),
      on: () => () => {},
    } as never);
    session.setPreview({ ...line('a', 100), text: 'draft' });
    expect((shown.at(-1)?.[0] as Drawing | undefined)?.text).toBe('draft');
    expect((session.drawings[0] as Drawing).text).toBeUndefined();
    session.setPreview(null);
    expect((shown.at(-1)?.[0] as Drawing | undefined)?.text).toBeUndefined();
  });
});

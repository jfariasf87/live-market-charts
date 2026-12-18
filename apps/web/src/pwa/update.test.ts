// Tests of `keepAppCurrent`: an installed update takes over at once and the page reloads onto it
// once; a first install reloads nothing; the page looks for a new build when it comes back into
// view, and a failed look is quiet.
import { describe, expect, it } from 'vitest';
import { keepAppCurrent, type UpdatingPage, type UpdatingWorker } from './update.ts';

function rig(update: () => Promise<unknown> = async () => undefined) {
  const waiting: (() => void)[] = [];
  const controlling: ((event: { readonly isUpdate?: boolean }) => void)[] = [];
  const visible: (() => void)[] = [];
  const calls = { skipWaiting: 0, update: 0, reload: 0 };
  const worker: UpdatingWorker = {
    addEventListener(type: 'waiting' | 'controlling', listener: never) {
      if (type === 'waiting') waiting.push(listener);
      else controlling.push(listener);
    },
    messageSkipWaiting: () => {
      calls.skipWaiting += 1;
    },
    update: () => {
      calls.update += 1;
      return update();
    },
  };
  const page: UpdatingPage = {
    reload: () => {
      calls.reload += 1;
    },
    onVisible: (listener) => visible.push(listener),
  };
  keepAppCurrent(worker, page);
  return {
    calls,
    waits: () => {
      for (const listener of waiting) listener();
    },
    controls: (event: { readonly isUpdate?: boolean }) => {
      for (const listener of controlling) listener(event);
    },
    shows: () => {
      for (const listener of visible) listener();
    },
  };
}

describe('keeping an open page on the current build', () => {
  it('asks an installed update to take over at once, and reloads onto it once', () => {
    const app = rig();
    app.waits();
    expect(app.calls.skipWaiting).toBe(1);
    app.controls({ isUpdate: true });
    app.controls({ isUpdate: true });
    expect(app.calls.reload).toBe(1);
  });

  it('reloads nothing when the first worker ever takes control', () => {
    const app = rig();
    app.controls({ isUpdate: false });
    app.controls({});
    expect(app.calls.reload).toBe(0);
  });

  it('looks for a new build each time the page comes back into view', async () => {
    let failures = 0;
    const app = rig(async () => {
      failures += 1;
      throw new Error('offline');
    });
    app.shows();
    app.shows();
    await Promise.resolve();
    expect(app.calls.update).toBe(2);
    expect(failures).toBe(2);
    expect(app.calls.reload).toBe(0);
  });
});

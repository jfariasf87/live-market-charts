// The Pine worker as the page starts it, on this test's global scope: it runs a script and never
// calls `fetch`, which its policy (`connect-src 'none'`) would refuse.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface Answer {
  readonly kind: string;
  readonly id: number;
  readonly ok: boolean;
  readonly value?: unknown;
  readonly error?: { readonly message: string };
}

const posted: Answer[] = [];
const fetched = vi.fn(() => Promise.reject(new Error('The Pine worker may not fetch.')));
let nextId = 1;

/** Sends the worker a request, as the page's client does, and resolves with its answer. */
async function ask(method: string, args: readonly unknown[]): Promise<Answer> {
  const id = nextId;
  nextId += 1;
  globalThis.dispatchEvent(
    new MessageEvent('message', { data: { kind: 'request', id, method, args } }),
  );
  return vi.waitFor(() => {
    const answer = posted.find((message) => message.kind === 'response' && message.id === id);
    if (answer === undefined) throw new Error(`no answer to ${method} yet`);
    return answer;
  });
}

beforeAll(async () => {
  vi.stubGlobal('fetch', fetched);
  vi.spyOn(globalThis, 'postMessage').mockImplementation((message: unknown) => {
    posted.push(message as Answer);
  });
  await import('./pine.worker.ts');
});

afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('the Pine worker', () => {
  it('starts, compiles a script and fetches nothing', async () => {
    expect(await ask('init', [{ coalesceMs: 0 }])).toMatchObject({ ok: true });
    const compiled = await ask('compile', ['//@version=6\nindicator("T")\nplot(close)']);
    expect(compiled).toMatchObject({ ok: true, value: { diagnostics: [] } });
    const broken = await ask('compile', ['//@version=6\nindicator("T")\nplot(close']);
    expect(broken).toMatchObject({ ok: true, value: { diagnostics: [{ code: 'PINE5001' }] } });
    expect(fetched).not.toHaveBeenCalled();
  });
});

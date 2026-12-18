// Test-only control plane for end-to-end tests (`MD_TEST_HOOKS=1`).
// Lets Playwright tests shift the fixture market's clock, push live fixture quotes/klines into the
// real stream pipeline, flush background alert deliveries, and inspect what was delivered.
// Never registered unless `MD_TEST_HOOKS` is explicitly enabled.
import type { AlertDelivery, AlertEvent } from '@md/protocol/alert';
import { Candle, type EpochMs, Timeframe } from '@md/protocol/base';
import { FixtureProvider } from '@md/providers/fixture';
import type { MarketProvider } from '@md/providers/provider';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { MarketComposition } from '../compose/index.ts';
import type { Clock } from '../contracts/clock.ts';
import type { DataStore } from '../db/index.ts';
import { httpProblem, requestPathname } from '../http/problem.ts';
import type { BoundRoute, RouteModule } from '../http/route.ts';
import { createTestClock, type TestClock } from './clock.ts';

/** Recorded alert delivery observed on `market.sink`. */
export interface RecordedAlertDelivery {
  readonly deliveredAt: EpochMs;
  readonly event: AlertEvent;
  readonly delivery: AlertDelivery;
}

export interface TestHooksAttachment {
  readonly providers: readonly MarketProvider[];
  readonly market: MarketComposition;
  readonly store: DataStore;
}

export interface TestHooksHandle {
  readonly clock: TestClock;
  /** Connects the hooks to the live server's providers, market composition, and store. */
  attach(target: TestHooksAttachment): void;
  /** Route module passed in `buildApp({ extraModules })` when `MD_TEST_HOOKS=1`. */
  readonly routes: RouteModule;
}

const ClockPatchBody = z
  .object({
    advanceMs: z.number().finite().optional(),
    nowMs: z.number().finite().optional(),
  })
  .refine((value) => value.advanceMs !== undefined || value.nowMs !== undefined, {
    message: 'Provide advanceMs or nowMs.',
  });

const PushQuoteBody = z.object({
  symbol: z.string().trim().min(1),
  price: z.number().finite().positive(),
  referencePrice: z.number().finite().positive().optional(),
  volume24h: z.number().finite().nonnegative().optional(),
  time: z.number().int().nonnegative().optional(),
});

const PushKlineBody = z.object({
  symbol: z.string().trim().min(1),
  base: Timeframe,
  candle: Candle,
});

/** Whether `MD_TEST_HOOKS` is explicitly enabled (`1` or `true`). */
export function isTestHooksEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const raw = env.MD_TEST_HOOKS?.trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

function findFixtureProvider(providers: readonly MarketProvider[]): FixtureProvider | undefined {
  for (const provider of providers) {
    if (provider instanceof FixtureProvider) return provider;
  }
  return undefined;
}

/** Creates the test-hooks clock, delivery recorder, and `/api/_test/*` route module. */
export function createTestHooks(baseClock: Clock): TestHooksHandle {
  const clock = createTestClock(baseClock);
  const recorded: RecordedAlertDelivery[] = [];
  let attached: TestHooksAttachment | undefined;
  let fixtureProvider: FixtureProvider | undefined;

  const attach = (target: TestHooksAttachment): void => {
    attached = target;
    fixtureProvider = findFixtureProvider(target.providers);
    target.market.sink.addChannel({
      async deliver(event: AlertEvent, delivery: AlertDelivery): Promise<void> {
        recorded.push({
          deliveredAt: clock.now(),
          event,
          delivery,
        });
      },
    });
  };

  const requireAttached = (url: string): TestHooksAttachment => {
    if (attached === undefined) {
      throw httpProblem('internal_error', {
        instance: requestPathname(url),
        detail: 'Test hooks are not attached to a running server.',
      });
    }
    return attached;
  };

  const requireFixture = (url: string): FixtureProvider => {
    if (fixtureProvider === undefined) {
      throw httpProblem('invalid_request', {
        instance: requestPathname(url),
        detail: 'Fixture market provider is not enabled (set MD_MARKET_FIXTURE=1).',
      });
    }
    return fixtureProvider;
  };

  const registerAll = (app: FastifyInstance): void => {
    app.get('/api/_test/state', async () => ({
      nowMs: clock.now(),
      offsetMs: clock.offset(),
      fixture: fixtureProvider !== undefined,
      streamSubscribers: fixtureProvider?.stream.subscribers ?? 0,
    }));

    app.post('/api/_test/clock', { schema: { body: ClockPatchBody } }, async (request) => {
      const body = request.body as z.output<typeof ClockPatchBody>;
      if (body.nowMs !== undefined) {
        clock.setNow(body.nowMs);
      } else if (body.advanceMs !== undefined) {
        clock.advance(body.advanceMs);
      }
      return {
        nowMs: clock.now(),
        offsetMs: clock.offset(),
      };
    });

    app.post('/api/_test/quote', { schema: { body: PushQuoteBody } }, async (request) => {
      const fixture = requireFixture(request.url);
      const body = request.body as z.output<typeof PushQuoteBody>;
      const time = body.time ?? clock.now();
      fixture.pushQuote({
        symbol: body.symbol,
        quote: {
          price: body.price,
          ...(body.referencePrice === undefined ? {} : { referencePrice: body.referencePrice }),
          ...(body.volume24h === undefined ? {} : { volume24h: body.volume24h }),
          time,
        },
      });
      return {
        pushed: true,
        symbol: body.symbol,
        price: body.price,
        time,
      };
    });

    app.post('/api/_test/kline', { schema: { body: PushKlineBody } }, async (request) => {
      const fixture = requireFixture(request.url);
      const body = request.body as z.output<typeof PushKlineBody>;
      fixture.push({
        symbol: body.symbol,
        base: body.base,
        candle: body.candle,
      });
      return {
        pushed: true,
        symbol: body.symbol,
        base: body.base,
        openTime: body.candle.openTime,
      };
    });

    app.post('/api/_test/flush', async (request) => {
      const current = requireAttached(request.url);
      await current.market.deps.pineAlertRunner.idle();
      await current.market.sink.flush();
      return { ok: true, nowMs: clock.now() };
    });

    app.get('/api/_test/deliveries', async (request) => {
      const current = requireAttached(request.url);
      const events = current.store.alertEvents.page({}, { limit: 100 }).items;
      const webhooks = current.store.webhooks.list().map((endpoint) => ({
        endpointId: endpoint.id,
        name: endpoint.name,
        deliveries: current.store.webhooks.deliveries(endpoint.id, { limit: 50 }).items,
      }));
      return {
        recorded: [...recorded],
        events,
        webhooks,
      };
    });

    app.delete('/api/_test/deliveries', async () => {
      recorded.length = 0;
      return { cleared: true };
    });
  };

  const routes: RouteModule = () => {
    const bound: BoundRoute = {
      // Dummy descriptor: `registerAll` binds the `/api/_test/*` endpoints directly on Fastify.
      route: {
        method: 'GET',
        path: '/_test/state',
        auth: false,
        response: null,
      },
      register(app: FastifyInstance): void {
        registerAll(app);
      },
    };
    return [bound];
  };

  return { clock, attach, routes };
}

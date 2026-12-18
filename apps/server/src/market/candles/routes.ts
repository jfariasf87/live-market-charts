// HTTP route module for `GET /api/market/candles` (`API_ROUTES.market.candles`) and
// `ProviderError` -> RFC 9457 Problem mapping.
import { API_ROUTES } from '@md/protocol/rest';
import type { ProviderError } from '@md/providers/provider';
import type { CandleService } from '../../contracts/market.ts';
import { type HttpProblemError, httpProblem, requestPathname } from '../../http/problem.ts';
import {
  type BoundRoute,
  defineHandler,
  type RouteModule,
  type ShellModule,
} from '../../http/route.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly candles?: CandleService;
  }
}

/**
 * Maps every `ProviderErrorKind` to its `@md/protocol/errors` `ErrorCode`:
 * - `other` -> `provider_unavailable` (M0-07 decision);
 * - `rate_limited` -> `provider_rate_limited`, preserving `retryAfterMs` (and `Retry-After`).
 */
export function problemFromProviderError(
  error: ProviderError,
  instance?: string,
): HttpProblemError {
  const detail = error.message;
  switch (error.kind) {
    case 'unknown_market':
      return httpProblem('unknown_market', { detail, instance });
    case 'unsupported_timeframe':
      return httpProblem('unsupported_timeframe', { detail, instance });
    case 'missing_key':
      return httpProblem('provider_missing_key', { detail, instance });
    case 'rate_limited':
      return httpProblem('provider_rate_limited', {
        detail,
        instance,
        ...(error.retryAfterMs === undefined
          ? {}
          : { retryAfterMs: Math.max(0, Math.round(error.retryAfterMs)) }),
      });
    case 'region_blocked':
      return httpProblem('provider_region_blocked', { detail, instance });
    case 'data':
      return httpProblem('provider_data_error', { detail, instance });
    case 'network':
    case 'disabled':
    case 'other':
      return httpProblem('provider_unavailable', { detail, instance });
  }
}

function bindCandlesHandler(resolveService: () => CandleService | undefined): BoundRoute {
  return defineHandler(API_ROUTES.market.candles, async ({ query, request, reply }) => {
    const instance = requestPathname(request.url);
    const service = resolveService();
    if (service === undefined) {
      throw httpProblem('provider_unavailable', {
        instance,
        detail: 'Candle service is not configured.',
      });
    }

    const controller = new AbortController();
    const onClose = () => {
      if (!reply.raw.writableEnded) {
        controller.abort(new Error('Client closed request'));
      }
    };
    reply.raw.once('close', onClose);

    try {
      const result = await service.candles(query, {
        lane: 'interactive',
        signal: controller.signal,
      });
      if (!result.ok) {
        throw problemFromProviderError(result.error, instance);
      }
      return result.value;
    } finally {
      reply.raw.removeListener('close', onClose);
    }
  });
}

/** Builds a standalone route module bound to a specific `CandleService`. */
export function createCandlesRoutes(service: CandleService): ShellModule {
  return () => [bindCandlesHandler(() => service)];
}

/** Route module registered in `ROUTE_MODULES` (`apps/server/src/http/modules.ts`). */
export const candlesRoutes: RouteModule = (deps) => [bindCandlesHandler(() => deps.candles)];

// HTTP routes for Web Push (`API_ROUTES.push.{vapidKey,devices,register,remove,test}`):
// serves the server's VAPID public key, lists and manages registered devices (never exposing their
// push endpoints or encryption keys), and sends interactive test notifications.
import type { PushDevice } from '@md/protocol/push';
import { API_ROUTES } from '@md/protocol/rest';
import type { Clock } from '../contracts/clock.ts';
import type { PushRepository, StoredPushDevice } from '../contracts/repositories/push.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';
import type { PushService } from './service.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly push?: PushRepository;
    readonly pushService?: PushService;
  }
}

/** Strips the push endpoint and encryption keys so they never leave the server. */
export function toPublicPushDevice(stored: StoredPushDevice): PushDevice {
  const { subscription: _subscription, ...device } = stored;
  return device;
}

/** Picks a short human-readable device name from a browser's User-Agent when the client sent none. */
export function deviceNameFromUserAgent(userAgent: string | undefined): string {
  if (userAgent === undefined || userAgent.trim().length === 0) return 'This browser';
  const ua = userAgent;
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Firefox\//i.test(ua)
      ? 'Firefox'
      : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
        ? 'Chrome'
        : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
          ? 'Safari'
          : 'Browser';
  const platform = /iPhone/i.test(ua)
    ? 'iPhone'
    : /iPad/i.test(ua)
      ? 'iPad'
      : /Android/i.test(ua)
        ? 'Android'
        : /Mac OS X/i.test(ua)
          ? 'Mac'
          : /Windows/i.test(ua)
            ? 'Windows'
            : /Linux/i.test(ua)
              ? 'Linux'
              : undefined;
  return platform === undefined ? browser : `${browser} on ${platform}`;
}

function serviceHostOf(endpoint: string): string {
  try {
    return new URL(endpoint).hostname || 'push';
  } catch {
    return 'push';
  }
}

function bindPushHandlers(
  resolveRepo: () => PushRepository | undefined,
  resolveService: () => PushService | undefined,
  clock: Clock,
): readonly BoundRoute[] {
  const routes = API_ROUTES.push;

  const requireRepo = (instance: string): PushRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Push device storage is not configured.',
      });
    }
    return repo;
  };

  const requireService = (instance: string): PushService => {
    const service = resolveService();
    if (service === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Web Push is not configured on this server.',
      });
    }
    return service;
  };

  return [
    defineHandler(routes.vapidKey, ({ request }) => {
      const instance = requestPathname(request.url);
      const service = requireService(instance);
      const result = service.vapidPublicKey();
      if (!result.ok) {
        throw httpProblem('storage_unavailable', {
          instance,
          detail: result.error.message,
        });
      }
      return { publicKey: result.publicKey };
    }),

    defineHandler(routes.devices, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return { devices: repo.devices().map(toPublicPushDevice) };
    }),

    defineHandler(routes.register, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const userAgent =
        typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent']
          : undefined;
      const name = body.name ?? deviceNameFromUserAgent(userAgent);
      const service = serviceHostOf(body.subscription.endpoint);
      const saved = repo.register({
        name,
        service,
        createdAt: clock.now(),
        subscription: body.subscription,
      });
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return toPublicPushDevice(saved.value);
    }),

    defineHandler(routes.remove, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const removed = repo.remove(params.id);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
    }),

    defineHandler(routes.test, async ({ params, request }) => {
      const instance = requestPathname(request.url);
      const service = requireService(instance);
      const result = await service.sendTest(params.id);
      if (result === undefined) {
        throw httpProblem('not_found', { instance });
      }
      return result;
    }),
  ];
}

/** Builds a standalone route module bound directly to a `PushService`. */
export function createPushRoutes(service: PushService): RouteModule {
  return () =>
    bindPushHandlers(
      () => service.push,
      () => service,
      service.clock,
    );
}

/** Route module reading push dependencies from `AppDeps`. */
export const pushRoutes: RouteModule = (deps) =>
  bindPushHandlers(
    () => deps.pushService?.push ?? deps.push,
    () => deps.pushService,
    deps.clock,
  );

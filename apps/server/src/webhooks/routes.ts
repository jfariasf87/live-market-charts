// HTTP routes for webhook endpoints (`API_ROUTES.webhook.{list,create,get,update,remove,test,deliveries}`):
// URL and header policy validation via `@md/core/webhook/policy`, sealed write-only secrets via
// `@md/server/secrets`, revision checks, test sends and delivery history.
import { checkEndpoint } from '@md/core/webhook/policy';
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES, DEFAULT_PAGE_SIZE } from '@md/protocol/rest';
import type { WebhookEndpoint } from '@md/protocol/webhook';
import type { Clock } from '../contracts/clock.ts';
import type {
  StoredWebhookEndpoint,
  WebhookRepository,
} from '../contracts/repositories/webhooks.ts';
import type { Draft, SealedSecret, Unrevisioned } from '../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../http/route.ts';
import { applySecretWrite, type SecretVault, secretState } from '../secrets/index.ts';
import type { WebhookService } from './delivery.ts';

declare module '../http/route.ts' {
  interface AppDeps {
    readonly webhookService?: WebhookService;
  }
}

/** Strips the sealed ciphertext and reports only `{ isSet }` for REST responses. */
export function toPublicWebhookEndpoint(stored: StoredWebhookEndpoint): WebhookEndpoint {
  const { secret, ...rest } = stored;
  return {
    ...rest,
    secret: secretState(secret),
  };
}

function bindWebhookHandlers(
  resolveRepo: () => WebhookRepository | undefined,
  resolveService: () => WebhookService | undefined,
  resolveVault: () => Pick<SecretVault, 'seal' | 'open'> | undefined,
  clock: Clock,
): readonly BoundRoute[] {
  const routes = API_ROUTES.webhook;

  const requireRepo = (instance: string): WebhookRepository => {
    const repo = resolveRepo();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Webhook storage is not configured.',
      });
    }
    return repo;
  };

  const requireEndpoint = (
    repo: WebhookRepository,
    id: EntityId,
    instance: string,
  ): StoredWebhookEndpoint => {
    const endpoint = repo.get(id);
    if (endpoint === undefined) {
      throw httpProblem('not_found', { instance });
    }
    return endpoint;
  };

  const requireVault = (instance: string): Pick<SecretVault, 'seal' | 'open'> => {
    const vault = resolveVault();
    if (vault === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Secret storage is not configured.',
      });
    }
    return vault;
  };

  return [
    defineHandler(routes.list, ({ request }) => {
      const repo = requireRepo(requestPathname(request.url));
      return { endpoints: repo.list().map(toPublicWebhookEndpoint) };
    }),

    defineHandler(routes.create, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);

      const policy = checkEndpoint({ url: body.url, headers: body.headers });
      if (!policy.ok) {
        throw httpProblem(policy.code, { instance, detail: policy.detail });
      }

      let sealedSecret: SealedSecret | undefined;
      if (body.secret !== undefined) {
        sealedSecret = requireVault(instance).seal(body.secret);
      }

      const now = clock.now();
      const draft: Draft<StoredWebhookEndpoint> = {
        name: body.name,
        ...(body.description === undefined ? {} : { description: body.description }),
        url: body.url,
        method: body.method,
        headers: body.headers,
        ...(body.bodyTemplate === undefined ? {} : { bodyTemplate: body.bodyTemplate }),
        isJson: body.isJson,
        enabled: body.enabled,
        ...(sealedSecret === undefined ? {} : { secret: sealedSecret }),
        createdAt: now,
        updatedAt: now,
      };
      const inserted = repo.insert(draft);
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }
      return toPublicWebhookEndpoint(inserted.value);
    }),

    defineHandler(routes.get, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      return toPublicWebhookEndpoint(requireEndpoint(repo, params.id, instance));
    }),

    defineHandler(routes.update, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const current = requireEndpoint(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }

      const policy = checkEndpoint({ url: body.url, headers: body.headers });
      if (!policy.ok) {
        throw httpProblem(policy.code, { instance, detail: policy.detail });
      }

      let nextSecret: SealedSecret | undefined = current.secret;
      if (body.secret !== undefined) {
        nextSecret =
          body.secret === null
            ? undefined
            : applySecretWrite(current.secret, body.secret, requireVault(instance));
      }

      const next: Unrevisioned<StoredWebhookEndpoint> = {
        id: current.id,
        name: body.name,
        ...(body.description === undefined ? {} : { description: body.description }),
        url: body.url,
        method: body.method,
        headers: body.headers,
        ...(body.bodyTemplate === undefined ? {} : { bodyTemplate: body.bodyTemplate }),
        isJson: body.isJson,
        enabled: body.enabled,
        ...(nextSecret === undefined ? {} : { secret: nextSecret }),
        createdAt: current.createdAt,
        updatedAt: Math.max(clock.now(), current.updatedAt),
      };
      const saved = repo.update(next, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }
      return toPublicWebhookEndpoint(saved.value);
    }),

    defineHandler(routes.remove, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      const removed = repo.remove(params.id, query.revision);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
    }),

    defineHandler(routes.test, async ({ params, request }) => {
      const instance = requestPathname(request.url);
      const service = resolveService();
      if (service === undefined) {
        throw httpProblem('storage_unavailable', {
          instance,
          detail: 'Webhook delivery is not configured.',
        });
      }
      const delivery = await service.sendTest(params.id);
      if (delivery === undefined) {
        throw httpProblem('not_found', { instance });
      }
      return delivery;
    }),

    defineHandler(routes.deliveries, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireRepo(instance);
      requireEndpoint(repo, params.id, instance);
      return repo.deliveries(params.id, {
        limit: query.limit ?? DEFAULT_PAGE_SIZE,
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
      });
    }),
  ];
}

/** Builds a standalone route module bound directly to a `WebhookService`. */
export function createWebhookRoutes(service: WebhookService): RouteModule {
  return () =>
    bindWebhookHandlers(
      () => service.webhooks,
      () => service,
      () => service.vault,
      service.clock,
    );
}

/** Route module reading webhook dependencies from `AppDeps`. */
export const webhookRoutes: RouteModule = (deps) =>
  bindWebhookHandlers(
    () => deps.webhookService?.webhooks ?? deps.webhooks,
    () => deps.webhookService,
    () => deps.webhookService?.vault ?? deps.vault,
    deps.clock,
  );

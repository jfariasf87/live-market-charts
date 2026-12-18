// HTTP routes for price alerts (`API_ROUTES.alert.{listPrice,createPrice,getPrice,updatePrice,
// setPriceState,removePrice}`): revision checks, duplicate and cap enforcement, webhook validation,
// and live runner synchronization.
import { isArmedAt } from '@md/core/alert';
import { findIdenticalAlert, setAlertState } from '@md/core/alert/engine';
import { MAX_ALERTS, type PriceAlert, type PriceAlertCreate } from '@md/protocol/alert';
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import type { Clock } from '../../contracts/clock.ts';
import type { AlertRepository } from '../../contracts/repositories/alerts.ts';
import type { WebhookRepository } from '../../contracts/repositories/webhooks.ts';
import type { Draft, Unrevisioned } from '../../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../../http/route.ts';
import type { PriceAlertRunner } from './runner.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly alerts?: AlertRepository;
    readonly webhooks?: WebhookRepository;
    readonly priceAlertRunner?: PriceAlertRunner;
  }
}

export interface PriceAlertRoutesOptions {
  readonly alerts: AlertRepository;
  readonly webhooks?: WebhookRepository;
  readonly runner?: PriceAlertRunner;
  readonly clock: Clock;
  /** Cap override for tests; defaults to protocol `MAX_ALERTS` (500). */
  readonly maxAlerts?: number;
}

function validateWebhookIds(
  webhookIds: readonly EntityId[],
  webhooks: WebhookRepository | undefined,
  instance: string,
): void {
  if (webhooks === undefined || webhookIds.length === 0) return;
  for (const endpointId of webhookIds) {
    if (webhooks.get(endpointId) === undefined) {
      throw httpProblem('unknown_webhook_endpoint', {
        instance,
        detail: `Webhook endpoint ${endpointId} does not exist.`,
      });
    }
  }
}

function fieldsFromPayload(
  body: PriceAlertCreate,
): Pick<
  PriceAlert,
  | 'market'
  | 'symbol'
  | 'name'
  | 'condition'
  | 'currency'
  | 'frequency'
  | 'note'
  | 'message'
  | 'delivery'
> {
  return {
    market: body.market,
    symbol: body.symbol,
    ...(body.name === undefined ? {} : { name: body.name }),
    condition: body.condition,
    currency: body.currency,
    frequency: body.frequency,
    ...(body.note === undefined ? {} : { note: body.note }),
    ...(body.message === undefined ? {} : { message: body.message }),
    delivery: body.delivery,
  };
}

function bindPriceAlertHandlers(
  resolveAlerts: () => AlertRepository | undefined,
  resolveWebhooks: () => WebhookRepository | undefined,
  resolveRunner: () => PriceAlertRunner | undefined,
  clock: Clock,
  maxAlerts: number,
): readonly BoundRoute[] {
  const routes = API_ROUTES.alert;

  const requireAlerts = (instance: string): AlertRepository => {
    const repo = resolveAlerts();
    if (repo === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Alert storage is not configured.',
      });
    }
    return repo;
  };

  const requireAlert = (repo: AlertRepository, id: EntityId, instance: string): PriceAlert => {
    const alert = repo.price.get(id);
    if (alert === undefined) {
      throw httpProblem('not_found', { instance });
    }
    return alert;
  };

  return [
    defineHandler(routes.listPrice, ({ request }) => {
      const repo = requireAlerts(requestPathname(request.url));
      return { alerts: repo.price.list() };
    }),

    defineHandler(routes.createPrice, ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      validateWebhookIds(body.delivery.webhookIds, resolveWebhooks(), instance);

      const existing = repo.price.list();
      const now = clock.now();
      const runner = resolveRunner();
      const baseline = runner?.currentBaseline(body.market, body.currency);
      const armed = baseline !== undefined ? isArmedAt(body.condition, baseline) : true;
      const fields = fieldsFromPayload(body);

      const candidate: PriceAlert = {
        id: '',
        revision: 0,
        ...fields,
        state: 'active',
        armed,
        createdAt: now,
        updatedAt: now,
      };
      if (findIdenticalAlert(existing, candidate) !== undefined) {
        throw httpProblem('alert_duplicate', { instance });
      }
      if (existing.length >= maxAlerts) {
        throw httpProblem('alert_limit_reached', { instance });
      }

      const draft: Draft<PriceAlert> = {
        ...fields,
        state: 'active',
        armed,
        createdAt: now,
        updatedAt: now,
      };
      const inserted = repo.price.insert(draft);
      if (!inserted.ok) {
        throw problemFromRefusal(inserted.error, instance);
      }

      runner?.onAlertSaved(inserted.value, baseline);
      return inserted.value;
    }),

    defineHandler(routes.getPrice, ({ params, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      return requireAlert(repo, params.id, instance);
    }),

    defineHandler(routes.updatePrice, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const current = requireAlert(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }
      validateWebhookIds(body.delivery.webhookIds, resolveWebhooks(), instance);

      const runner = resolveRunner();
      const baseline = runner?.currentBaseline(body.market, body.currency);
      const fields = fieldsFromPayload(body);
      // Protocol invariant: only a `once` alert can stand in `triggered`.
      const nextState =
        current.state === 'triggered' && body.frequency !== 'once' ? 'active' : current.state;
      const armed = baseline !== undefined ? isArmedAt(body.condition, baseline) : current.armed;
      const updatedAt = Math.max(clock.now(), current.updatedAt);

      const candidate: PriceAlert = {
        id: current.id,
        revision: current.revision,
        ...fields,
        state: nextState,
        armed,
        ...(current.lastTriggeredAt === undefined
          ? {}
          : { lastTriggeredAt: current.lastTriggeredAt }),
        createdAt: current.createdAt,
        updatedAt,
      };
      if (findIdenticalAlert(repo.price.list(), candidate) !== undefined) {
        throw httpProblem('alert_duplicate', { instance });
      }

      const { revision: _revision, ...next }: PriceAlert = candidate;
      const saved = repo.price.update(next as Unrevisioned<PriceAlert>, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }

      runner?.onAlertSaved(saved.value, baseline);
      return saved.value;
    }),

    defineHandler(routes.setPriceState, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const current = requireAlert(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }

      const runner = resolveRunner();
      const baseline =
        body.state === 'active'
          ? runner?.currentBaseline(current.market, current.currency)
          : undefined;
      const now = Math.max(clock.now(), current.updatedAt);
      const transitioned = setAlertState(current, body.state, baseline, now);
      const { revision: _revision, ...next } = transitioned;

      const saved = repo.price.update(next, body.revision);
      if (!saved.ok) {
        throw problemFromRefusal(saved.error, instance);
      }

      runner?.onAlertStateChanged(saved.value, baseline);
      return saved.value;
    }),

    defineHandler(routes.removePrice, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const removed = repo.price.remove(params.id, query.revision);
      if (!removed.ok) {
        throw problemFromRefusal(removed.error, instance);
      }
      resolveRunner()?.onAlertRemoved(params.id);
    }),
  ];
}

/** Builds a standalone route module bound to explicit price-alert dependencies. */
export function createPriceAlertRoutes(options: PriceAlertRoutesOptions): RouteModule {
  return () =>
    bindPriceAlertHandlers(
      () => options.alerts,
      () => options.webhooks,
      () => options.runner,
      options.clock,
      options.maxAlerts ?? MAX_ALERTS,
    );
}

/** Route module for price alert routes (`listPrice` … `removePrice`). */
export const priceAlertRoutes: RouteModule = (deps) =>
  bindPriceAlertHandlers(
    () => deps.alerts,
    () => deps.webhooks,
    () => deps.priceAlertRunner,
    deps.clock,
    MAX_ALERTS,
  );

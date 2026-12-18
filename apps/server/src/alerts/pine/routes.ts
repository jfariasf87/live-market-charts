// HTTP routes for Pine alerts (`API_ROUTES.alert.{listPine,createPine,getPine,updatePine,
// setPineState,removePine}`): revision checks, the alert cap, webhook validation, the script check
// DegenView's arming sheet makes (it compiles, and it raises alerts), and the runner kept in step.
import {
  MAX_ALERTS,
  type PineAlert,
  type PineAlertCreate,
  type PineAlertState,
} from '@md/protocol/alert';
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import type { Clock } from '../../contracts/clock.ts';
import type { AlertRepository } from '../../contracts/repositories/alerts.ts';
import type { WebhookRepository } from '../../contracts/repositories/webhooks.ts';
import type { Draft } from '../../contracts/store.ts';
import { httpProblem, problemFromRefusal, requestPathname } from '../../http/problem.ts';
import { type BoundRoute, defineHandler, type RouteModule } from '../../http/route.ts';
import type { PineAlertRunner } from './runner.ts';
import { diagnosticMessage, runKeyOf } from './subscription.ts';

declare module '../../http/route.ts' {
  interface AppDeps {
    readonly pineAlertRunner?: PineAlertRunner;
  }
}

type PineAlertFields = Pick<
  PineAlert,
  | 'scriptName'
  | 'script'
  | 'source'
  | 'inputs'
  | 'market'
  | 'timeframe'
  | 'construction'
  | 'frequency'
  | 'note'
  | 'delivery'
>;

function fieldsOf(body: PineAlertCreate): PineAlertFields {
  return {
    scriptName: body.scriptName,
    ...(body.script === undefined ? {} : { script: body.script }),
    source: body.source,
    inputs: body.inputs,
    market: body.market,
    timeframe: body.timeframe,
    ...(body.construction === undefined ? {} : { construction: body.construction }),
    ...(body.frequency === undefined ? {} : { frequency: body.frequency }),
    ...(body.note === undefined ? {} : { note: body.note }),
    delivery: body.delivery,
  };
}

function validateWebhookIds(
  webhookIds: readonly EntityId[],
  webhooks: WebhookRepository | undefined,
  instance: string,
): void {
  if (webhooks === undefined) return;
  for (const endpointId of webhookIds) {
    if (webhooks.get(endpointId) === undefined) {
      throw httpProblem('unknown_webhook_endpoint', {
        instance,
        detail: `Webhook endpoint ${endpointId} does not exist.`,
      });
    }
  }
}

/**
 * Refuses a script that cannot run as an alert, as DegenView's arming sheet blocks it: one that
 * does not compile (`pine_compile_error`, with its first error) and one with no `alert()` or
 * `alertcondition()` call ("No alerts in this script").
 */
async function checkScript(runner: PineAlertRunner, source: string, instance: string) {
  const compiled = await runner.compile(source);
  const error = compiled.diagnostics.find((diagnostic) => diagnostic.severity === 'error');
  if (error !== undefined) {
    throw httpProblem('pine_compile_error', { instance, detail: diagnosticMessage(error) });
  }
  if (compiled.alertSites.length === 0) {
    throw httpProblem('pine_no_alert_calls', {
      instance,
      detail: 'The script has no alert() or alertcondition() calls.',
    });
  }
}

/**
 * The state an edit leaves: a spent alert that is no longer `once` runs again, and a failed one
 * whose script, inputs or market changed is tried again; otherwise the state stays.
 */
function stateAfterEdit(current: PineAlert, next: PineAlertFields): PineAlertState {
  if (current.state === 'triggered' && next.frequency !== 'once') return 'active';
  if (current.state === 'failed' && runKeyOf(current) !== runKeyOf(next)) return 'active';
  return current.state;
}

function bindPineAlertHandlers(
  resolveAlerts: () => AlertRepository | undefined,
  resolveWebhooks: () => WebhookRepository | undefined,
  resolveRunner: () => PineAlertRunner | undefined,
  clock: Clock,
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

  const requireRunner = (instance: string): PineAlertRunner => {
    const runner = resolveRunner();
    if (runner === undefined) {
      throw httpProblem('storage_unavailable', {
        instance,
        detail: 'Pine alerts are not running on this server.',
      });
    }
    return runner;
  };

  const requireAlert = (repo: AlertRepository, id: EntityId, instance: string): PineAlert => {
    const alert = repo.pine.get(id);
    if (alert === undefined) throw httpProblem('not_found', { instance });
    return alert;
  };

  return [
    defineHandler(routes.listPine, ({ request }) => {
      const repo = requireAlerts(requestPathname(request.url));
      return { alerts: repo.pine.list() };
    }),

    defineHandler(routes.createPine, async ({ body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const runner = requireRunner(instance);
      validateWebhookIds(body.delivery.webhookIds, resolveWebhooks(), instance);
      const full = () => repo.pine.list().length >= MAX_ALERTS;
      if (full()) throw httpProblem('alert_limit_reached', { instance });
      await checkScript(runner, body.source, instance);
      // Again after the check, which waited: creates sent together must not pass the cap.
      if (full()) throw httpProblem('alert_limit_reached', { instance });

      const now = clock.now();
      const draft: Draft<PineAlert> = {
        ...fieldsOf(body),
        state: 'active',
        createdAt: now,
        updatedAt: now,
      };
      const inserted = repo.pine.insert(draft);
      if (!inserted.ok) throw problemFromRefusal(inserted.error, instance);
      runner.onAlertSaved(inserted.value);
      return inserted.value;
    }),

    defineHandler(routes.getPine, ({ params, request }) => {
      const instance = requestPathname(request.url);
      return requireAlert(requireAlerts(instance), params.id, instance);
    }),

    defineHandler(routes.updatePine, async ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const runner = requireRunner(instance);
      const current = requireAlert(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }
      validateWebhookIds(body.delivery.webhookIds, resolveWebhooks(), instance);
      if (body.source !== current.source) await checkScript(runner, body.source, instance);

      const fields = fieldsOf(body);
      const state = stateAfterEdit(current, fields);
      const next: Omit<PineAlert, 'revision'> = {
        id: current.id,
        ...fields,
        state,
        ...(state === 'failed' && current.error !== undefined ? { error: current.error } : {}),
        ...(current.lastTriggeredAt === undefined
          ? {}
          : { lastTriggeredAt: current.lastTriggeredAt }),
        createdAt: current.createdAt,
        updatedAt: Math.max(clock.now(), current.updatedAt),
      };
      const saved = repo.pine.update(next, body.revision);
      if (!saved.ok) throw problemFromRefusal(saved.error, instance);
      runner.onAlertSaved(saved.value);
      return saved.value;
    }),

    defineHandler(routes.setPineState, ({ params, body, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const current = requireAlert(repo, params.id, instance);
      if (current.revision !== body.revision) {
        throw httpProblem('revision_conflict', { revision: current.revision, instance });
      }
      // Resuming a failed or spent alert runs its script again from the start; pausing clears
      // the error a failed alert carried, which only a failed alert may hold.
      const { revision: _revision, error: _error, ...rest } = current;
      const saved = repo.pine.update(
        { ...rest, state: body.state, updatedAt: Math.max(clock.now(), current.updatedAt) },
        body.revision,
      );
      if (!saved.ok) throw problemFromRefusal(saved.error, instance);
      resolveRunner()?.onAlertSaved(saved.value);
      return saved.value;
    }),

    defineHandler(routes.removePine, ({ params, query, request }) => {
      const instance = requestPathname(request.url);
      const repo = requireAlerts(instance);
      const removed = repo.pine.remove(params.id, query.revision);
      if (!removed.ok) throw problemFromRefusal(removed.error, instance);
      resolveRunner()?.onAlertRemoved(params.id);
    }),
  ];
}

/** Route module for the Pine alert routes (`listPine` … `removePine`). */
export const pineAlertRoutes: RouteModule = (deps) =>
  bindPineAlertHandlers(
    () => deps.alerts,
    () => deps.webhooks,
    () => deps.pineAlertRunner,
    deps.clock,
  );

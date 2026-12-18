// The Alerts page (`/alerts`): price alerts and Pine alerts CRUD with pause/resume, alert events
// log, webhook endpoints management, and Web Push device controls.
import type { PineAlert, PriceAlert } from '@md/protocol/alert';
import { SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Code2, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card, Section } from '../../ui/Card.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import {
  type AlertsSeams,
  alertStateClass,
  formatPineFrequency,
  formatPriceAlertCondition,
  PINE_ALERTS_KEY,
  PRICE_ALERTS_KEY,
  pineAlertsQuery,
  priceAlertsQuery,
} from './api.ts';
import { EventsPanel } from './EventsPanel.tsx';
import { PineAlertDialog } from './PineAlertDialog.tsx';
import { PriceAlertDialog } from './PriceAlertDialog.tsx';
import { PushPanel } from './PushPanel.tsx';
import { WebhooksPanel } from './WebhooksPanel.tsx';

type AlertsTab = 'alerts' | 'events' | 'webhooks' | 'push';

type DeleteTarget =
  | { readonly kind: 'price'; readonly alert: PriceAlert }
  | { readonly kind: 'pine'; readonly alert: PineAlert };

export function AlertsPage({ seams }: { readonly seams?: AlertsSeams }) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<AlertsTab>('alerts');
  const [priceDialog, setPriceDialog] = useState<{ open: boolean; alert?: PriceAlert }>({
    open: false,
  });
  const [pineDialog, setPineDialog] = useState<{ open: boolean; alert?: PineAlert }>({
    open: false,
  });
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const priceQuery = useQuery(priceAlertsQuery(api));
  const pineQuery = useQuery(pineAlertsQuery(api));

  const togglePriceState = useMutation({
    mutationFn: (alert: PriceAlert) =>
      api.call(API_ROUTES.alert.setPriceState, {
        params: { id: alert.id },
        body: { revision: alert.revision, state: alert.state === 'active' ? 'paused' : 'active' },
      }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: PRICE_ALERTS_KEY });
    },
    onError: (error) => {
      setActionError(describeError(error, m));
    },
  });

  const togglePineState = useMutation({
    mutationFn: (alert: PineAlert) =>
      api.call(API_ROUTES.alert.setPineState, {
        params: { id: alert.id },
        body: { revision: alert.revision, state: alert.state === 'active' ? 'paused' : 'active' },
      }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: PINE_ALERTS_KEY });
    },
    onError: (error) => {
      setActionError(describeError(error, m));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (target: DeleteTarget) => {
      if (target.kind === 'price') {
        await api.call(API_ROUTES.alert.removePrice, {
          params: { id: target.alert.id },
          query: { revision: target.alert.revision },
        });
      } else {
        await api.call(API_ROUTES.alert.removePine, {
          params: { id: target.alert.id },
          query: { revision: target.alert.revision },
        });
      }
    },
    onSuccess: async (_data, target) => {
      setDeleting(null);
      setActionError(null);
      await queryClient.invalidateQueries({
        queryKey: target.kind === 'price' ? PRICE_ALERTS_KEY : PINE_ALERTS_KEY,
      });
    },
    onError: (error) => {
      setDeleting(null);
      setActionError(describeError(error, m));
    },
  });

  const priceAlerts = priceQuery.data?.alerts ?? [];
  const pineAlerts = pineQuery.data?.alerts ?? [];

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-semibold">{m.alerts.pageTitle}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            tone="prominent"
            icon={<Plus size={14} aria-hidden />}
            onClick={() => setPriceDialog({ open: true })}
          >
            {m.alerts.newPriceAlert}
          </Button>
          <Button
            icon={<Code2 size={14} aria-hidden />}
            onClick={() => setPineDialog({ open: true })}
          >
            {m.alerts.newPineAlert}
          </Button>
        </div>
      </header>

      <div className="overflow-x-auto">
        <Segmented
          label={m.alerts.sectionsLabel}
          value={tab}
          onChange={setTab}
          options={[
            { value: 'alerts', label: m.alerts.tabs.alerts },
            { value: 'events', label: m.alerts.tabs.events },
            { value: 'webhooks', label: m.alerts.tabs.webhooks },
            { value: 'push', label: m.alerts.tabs.push },
          ]}
        />
      </div>

      {actionError === null ? null : <StatusMessage tone="error">{actionError}</StatusMessage>}

      {tab === 'alerts' ? (
        <div className="flex flex-col gap-6">
          <Section
            title={m.alerts.priceSection.title}
            description={m.alerts.priceSection.description}
          >
            {priceQuery.isPending ? (
              <div className="flex items-center justify-center py-8">
                <LoadingIndicator size={24} label={m.alerts.priceSection.loading} />
              </div>
            ) : priceQuery.isError ? (
              <EmptyState
                icon={<Bell size={28} aria-hidden />}
                title={m.alerts.priceSection.loadFailed}
                message={describeError(priceQuery.error, m)}
                action={
                  <Button tone="prominent" onClick={() => void priceQuery.refetch()}>
                    {m.common.tryAgain}
                  </Button>
                }
              />
            ) : priceAlerts.length === 0 ? (
              <Card className="p-4">
                <EmptyState
                  icon={<Bell size={28} aria-hidden />}
                  title={m.alerts.priceSection.emptyTitle}
                  message={m.alerts.priceSection.emptyMessage}
                />
              </Card>
            ) : (
              <Card className="divide-y divide-separator">
                {priceAlerts.map((alert) => {
                  const chartTo = `/chart?source=${encodeURIComponent(alert.market.source)}&symbol=${encodeURIComponent(alert.market.symbol)}`;
                  return (
                    <div
                      key={alert.id}
                      className="flex flex-wrap items-start justify-between gap-3 p-3 sm:p-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <TextLink
                            to={chartTo}
                            className="font-medium text-text no-underline hover:underline coarse:inline-flex coarse:min-h-11 coarse:items-center"
                          >
                            {alert.symbol}
                          </TextLink>
                          <span className="text-caption text-text-secondary">
                            {SOURCE_DISPLAY_NAMES[alert.market.source]} · {alert.market.symbol}
                          </span>
                          <span
                            className={`text-caption font-medium ${alertStateClass(alert.state)}`}
                          >
                            {m.alerts.states[alert.state]}
                          </span>
                        </div>
                        <p className="text-body text-text">{formatPriceAlertCondition(alert, m)}</p>
                        <p className="text-caption text-text-secondary">
                          {alert.frequency === 'once'
                            ? m.alerts.frequency.once
                            : m.alerts.frequency.everyTime}
                          {alert.delivery.push ? m.alerts.deliveryMeta.pushSuffix : ''}
                          {alert.delivery.webhookIds.length > 0
                            ? m.alerts.deliveryMeta.webhooksSuffix(alert.delivery.webhookIds.length)
                            : ''}
                        </p>
                        {alert.note === undefined ? null : (
                          <p className="text-caption text-text-tertiary">{alert.note}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          tone="quiet"
                          icon={
                            alert.state === 'active' ? (
                              <Pause size={13} aria-hidden />
                            ) : (
                              <Play size={13} aria-hidden />
                            )
                          }
                          onClick={() => togglePriceState.mutate(alert)}
                        >
                          {alert.state === 'active'
                            ? m.alerts.actions.pause
                            : m.alerts.actions.resume}
                        </Button>
                        <Button
                          tone="quiet"
                          aria-label={m.alerts.actions.editAlertAria(alert.symbol)}
                          icon={<Pencil size={13} aria-hidden />}
                          onClick={() => setPriceDialog({ open: true, alert })}
                        >
                          {m.alerts.actions.edit}
                        </Button>
                        <Button
                          tone="destructive"
                          aria-label={m.alerts.actions.deleteAlertAria(alert.symbol)}
                          icon={<Trash2 size={13} aria-hidden />}
                          onClick={() => setDeleting({ kind: 'price', alert })}
                        >
                          {m.alerts.actions.delete}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </Card>
            )}
          </Section>

          <Section
            title={m.alerts.pineSection.title}
            description={m.alerts.pineSection.description}
          >
            {pineQuery.isPending ? (
              <div className="flex items-center justify-center py-8">
                <LoadingIndicator size={24} label={m.alerts.pineSection.loading} />
              </div>
            ) : pineQuery.isError ? (
              <EmptyState
                icon={<Code2 size={28} aria-hidden />}
                title={m.alerts.pineSection.loadFailed}
                message={describeError(pineQuery.error, m)}
                action={
                  <Button tone="prominent" onClick={() => void pineQuery.refetch()}>
                    {m.common.tryAgain}
                  </Button>
                }
              />
            ) : pineAlerts.length === 0 ? (
              <Card className="p-4">
                <EmptyState
                  icon={<Code2 size={28} aria-hidden />}
                  title={m.alerts.pineSection.emptyTitle}
                  message={m.alerts.pineSection.emptyMessage}
                />
              </Card>
            ) : (
              <Card className="divide-y divide-separator">
                {pineAlerts.map((alert) => {
                  const chartTo = `/chart?source=${encodeURIComponent(alert.market.source)}&symbol=${encodeURIComponent(alert.market.symbol)}&timeframe=${encodeURIComponent(alert.timeframe)}`;
                  return (
                    <div
                      key={alert.id}
                      className="flex flex-wrap items-start justify-between gap-3 p-3 sm:p-4"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <TextLink
                            to={chartTo}
                            className="font-medium text-text no-underline hover:underline coarse:inline-flex coarse:min-h-11 coarse:items-center"
                          >
                            {alert.scriptName}
                          </TextLink>
                          <span className="text-caption text-text-secondary">
                            {SOURCE_DISPLAY_NAMES[alert.market.source]} · {alert.market.symbol} ·{' '}
                            {alert.timeframe}
                          </span>
                          <span
                            className={`text-caption font-medium ${alertStateClass(alert.state)}`}
                          >
                            {m.alerts.states[alert.state]}
                          </span>
                        </div>
                        <p className="text-caption text-text-secondary">
                          {formatPineFrequency(alert.frequency, m)}
                          {alert.delivery.push ? m.alerts.deliveryMeta.pushSuffix : ''}
                          {alert.delivery.webhookIds.length > 0
                            ? m.alerts.deliveryMeta.webhooksSuffix(alert.delivery.webhookIds.length)
                            : ''}
                        </p>
                        {alert.error === undefined ? null : (
                          <p className="text-caption text-down">{alert.error.message}</p>
                        )}
                        {alert.note === undefined ? null : (
                          <p className="text-caption text-text-tertiary">{alert.note}</p>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          tone="quiet"
                          icon={
                            alert.state === 'active' ? (
                              <Pause size={13} aria-hidden />
                            ) : (
                              <Play size={13} aria-hidden />
                            )
                          }
                          onClick={() => togglePineState.mutate(alert)}
                        >
                          {alert.state === 'active'
                            ? m.alerts.actions.pause
                            : m.alerts.actions.resume}
                        </Button>
                        <Button
                          tone="quiet"
                          aria-label={m.alerts.actions.editAlertAria(alert.scriptName)}
                          icon={<Pencil size={13} aria-hidden />}
                          onClick={() => setPineDialog({ open: true, alert })}
                        >
                          {m.alerts.actions.edit}
                        </Button>
                        <Button
                          tone="destructive"
                          aria-label={m.alerts.actions.deleteAlertAria(alert.scriptName)}
                          icon={<Trash2 size={13} aria-hidden />}
                          onClick={() => setDeleting({ kind: 'pine', alert })}
                        >
                          {m.alerts.actions.delete}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </Card>
            )}
          </Section>
        </div>
      ) : null}

      {tab === 'events' ? <EventsPanel /> : null}
      {tab === 'webhooks' ? <WebhooksPanel /> : null}
      {tab === 'push' ? (
        <PushPanel {...(seams?.pushEnv === undefined ? {} : { pushEnv: seams.pushEnv })} />
      ) : null}

      <PriceAlertDialog
        open={priceDialog.open}
        onOpenChange={(open) => setPriceDialog((prev) => ({ ...prev, open }))}
        {...(priceDialog.alert === undefined ? {} : { alert: priceDialog.alert })}
      />

      <PineAlertDialog
        open={pineDialog.open}
        onOpenChange={(open) => setPineDialog((prev) => ({ ...prev, open }))}
        {...(pineDialog.alert === undefined ? {} : { alert: pineDialog.alert })}
        {...(seams?.compileScript === undefined ? {} : { compileScript: seams.compileScript })}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={m.alerts.deleteDialog.title}
        message={
          deleting === null
            ? ''
            : deleting.kind === 'price'
              ? m.alerts.deleteDialog.priceMessage(
                  deleting.alert.symbol,
                  formatPriceAlertCondition(deleting.alert, m),
                )
              : m.alerts.deleteDialog.pineMessage(
                  deleting.alert.scriptName,
                  deleting.alert.market.symbol,
                )
        }
        action={m.alerts.actions.delete}
        destructive
        busy={deleteMutation.isPending}
        onAction={() => {
          if (deleting !== null) deleteMutation.mutate(deleting);
        }}
      />
    </div>
  );
}

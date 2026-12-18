// Alert events log panel: lists fired price and Pine alerts newest-first with filter, mark seen,
// clear history, delivery outcomes, and chart links.
import type { AlertEvent } from '@md/protocol/alert';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, History, Trash2 } from 'lucide-react';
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
import { useTimeZone } from '../settings/zone.ts';
import {
  ALERT_EVENTS_KEY,
  alertEventsQuery,
  chartLinkForEvent,
  formatTimestamp,
  webhookErrorLabel,
} from './api.ts';

type EventFilter = 'all' | 'price' | 'pine';

function DeliverySummary({ event }: { readonly event: AlertEvent }) {
  const m = useMessages();
  const e = m.alerts.events;
  const parts: string[] = [];
  if (event.push !== undefined) {
    if (event.push.state === 'delivered') {
      parts.push(e.pushDelivered(event.push.devices));
    } else if (event.push.state === 'failed') {
      parts.push(event.push.error ? e.pushFailedWith(event.push.error) : e.pushFailed);
    } else if (event.push.state === 'suppressed') {
      parts.push(e.pushSuppressed);
    } else {
      parts.push(e.pushPending);
    }
  }
  for (const wh of event.webhooks) {
    if (wh.state === 'delivered') {
      parts.push(e.webhookDelivered(wh.statusCode ?? 200));
    } else if (wh.state === 'failed') {
      parts.push(
        wh.error
          ? e.webhookFailedWith(webhookErrorLabel(wh.error, wh.statusCode, m))
          : e.webhookFailed,
      );
    } else {
      parts.push(e.webhookPending);
    }
  }
  if (parts.length === 0) return null;
  return <p className="text-caption text-text-tertiary">{parts.join(' · ')}</p>;
}

export function EventsPanel() {
  const m = useMessages();
  const e = m.alerts.events;
  const zone = useTimeZone();
  const api = useApi();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<EventFilter>('all');
  const [confirmClear, setConfirmClear] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const query = useQuery(alertEventsQuery(api, filter === 'all' ? undefined : filter));

  const markSeenMutation = useMutation({
    mutationFn: (through: number) => api.call(API_ROUTES.alert.markSeen, { body: { through } }),
    onSuccess: async () => {
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ALERT_EVENTS_KEY });
    },
    onError: (error) => {
      setActionError(describeError(error, m));
    },
  });

  const clearMutation = useMutation({
    mutationFn: () => api.call(API_ROUTES.alert.clearEvents, {}),
    onSuccess: async () => {
      setConfirmClear(false);
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ALERT_EVENTS_KEY });
    },
    onError: (error) => {
      setConfirmClear(false);
      setActionError(describeError(error, m));
    },
  });

  const items = query.data?.items ?? [];
  const unseenCount = query.data?.unseenCount ?? 0;
  const newestAt = items[0]?.at;

  return (
    <Section
      title={e.title}
      description={unseenCount > 0 ? e.unseenDescription(unseenCount) : e.defaultDescription}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
        <Segmented
          label={e.filterLabel}
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: e.filterAll },
            { value: 'price', label: e.filterPrice },
            { value: 'pine', label: e.filterPine },
          ]}
        />
        <div className="flex items-center gap-1.5">
          {unseenCount > 0 && newestAt !== undefined ? (
            <Button
              icon={<CheckCheck size={14} aria-hidden />}
              busy={markSeenMutation.isPending}
              onClick={() => markSeenMutation.mutate(newestAt)}
            >
              {e.markSeen}
            </Button>
          ) : null}
          {items.length > 0 ? (
            <Button
              tone="destructive"
              icon={<Trash2 size={14} aria-hidden />}
              onClick={() => setConfirmClear(true)}
            >
              {e.clearHistory}
            </Button>
          ) : null}
        </div>
      </div>

      {actionError === null ? null : <StatusMessage tone="error">{actionError}</StatusMessage>}

      {query.isPending ? (
        <div className="flex items-center justify-center py-12">
          <LoadingIndicator size={24} label={e.loading} />
        </div>
      ) : query.isError ? (
        <EmptyState
          icon={<History size={28} aria-hidden />}
          title={e.loadFailed}
          message={describeError(query.error, m)}
          action={
            <Button tone="prominent" onClick={() => void query.refetch()}>
              {m.common.tryAgain}
            </Button>
          }
        />
      ) : items.length === 0 ? (
        <Card className="p-4">
          <EmptyState
            icon={<History size={28} aria-hidden />}
            title={e.emptyTitle}
            message={e.emptyMessage}
          />
        </Card>
      ) : (
        <Card className="divide-y divide-separator">
          {items.map((event) => (
            <div key={event.id} className="flex flex-col gap-1 p-3 sm:p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-text">{event.title}</span>
                  <span className="rounded bg-well px-1.5 py-0.5 text-caption text-text-secondary">
                    {event.kind === 'price' ? e.filterPrice : e.filterPine}
                  </span>
                  {event.origin === 'catch_up' ? (
                    <span className="text-caption text-caution">{e.delayed}</span>
                  ) : null}
                </div>
                <span className="text-caption text-text-secondary">
                  {formatTimestamp(event.at, zone)}
                </span>
              </div>
              {event.message.length > 0 ? (
                <p className="text-body text-text-secondary">{event.message}</p>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <DeliverySummary event={event} />
                <TextLink to={chartLinkForEvent(event)}>{m.alerts.actions.openChart}</TextLink>
              </div>
            </div>
          ))}
        </Card>
      )}

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title={e.clearTitle}
        message={e.clearMessage}
        action={e.clearHistory}
        destructive
        busy={clearMutation.isPending}
        onAction={() => clearMutation.mutate()}
      />
    </Section>
  );
}

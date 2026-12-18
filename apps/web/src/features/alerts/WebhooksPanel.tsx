// Webhook endpoints management panel: list, add, edit, delete, and interactive test send.
import { replaceSecret } from '@md/core/webhook/policy';
import { redactUrl } from '@md/core/webhook/redact';
import type { EntityId } from '@md/protocol/base';
import { API_ROUTES } from '@md/protocol/rest';
import type { WebhookDelivery, WebhookEndpoint } from '@md/protocol/webhook';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Send, Trash2, Webhook } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, type Messages, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card, Section } from '../../ui/Card.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { WEBHOOKS_KEY, webhookErrorLabel, webhooksQuery } from './api.ts';
import { WebhookDialog } from './WebhookDialog.tsx';

function formatTestOutcome(
  delivery: WebhookDelivery,
  m: Messages,
): {
  readonly tone: 'neutral' | 'error';
  readonly text: string;
} {
  if (delivery.state === 'delivered') {
    return {
      tone: 'neutral',
      text: m.alerts.webhooks.testDelivered(delivery.statusCode ?? 200),
    };
  }
  if (delivery.state === 'failed' && delivery.error !== undefined) {
    return {
      tone: 'error',
      text: m.alerts.webhooks.testFailed(webhookErrorLabel(delivery.error, delivery.statusCode, m)),
    };
  }
  return { tone: 'neutral', text: m.alerts.webhooks.testSent };
}

export function WebhooksPanel() {
  const m = useMessages();
  const w = m.alerts.webhooks;
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery(webhooksQuery(api));

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<WebhookEndpoint | undefined>(undefined);
  const [deleting, setDeleting] = useState<WebhookEndpoint | null>(null);
  const [testingId, setTestingId] = useState<EntityId | null>(null);
  const [testResults, setTestResults] = useState<
    Readonly<Record<EntityId, { readonly tone: 'neutral' | 'error'; readonly text: string }>>
  >({});
  const [actionError, setActionError] = useState<string | null>(null);

  const testMutation = useMutation({
    mutationFn: (id: EntityId) => api.call(API_ROUTES.webhook.test, { params: { id } }),
    onMutate: (id) => {
      setTestingId(id);
      setActionError(null);
    },
    onSuccess: (delivery, id) => {
      setTestResults((prev) => ({ ...prev, [id]: formatTestOutcome(delivery, m) }));
    },
    onError: (error, id) => {
      setTestResults((prev) => ({
        ...prev,
        [id]: {
          tone: 'error',
          text: describeError(error, m),
        },
      }));
    },
    onSettled: () => setTestingId(null),
  });

  const deleteMutation = useMutation({
    mutationFn: (endpoint: WebhookEndpoint) =>
      api.call(API_ROUTES.webhook.remove, {
        params: { id: endpoint.id },
        query: { revision: endpoint.revision },
      }),
    onSuccess: async () => {
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY });
    },
    onError: (error) => {
      setDeleting(null);
      setActionError(describeError(error, m));
    },
  });

  const openCreate = () => {
    setEditing(undefined);
    setDialogOpen(true);
  };

  const openEdit = (endpoint: WebhookEndpoint) => {
    setEditing(endpoint);
    setDialogOpen(true);
  };

  if (query.isPending) {
    return (
      <div className="flex items-center justify-center py-12">
        <LoadingIndicator size={24} label={w.loading} />
      </div>
    );
  }

  if (query.isError) {
    return (
      <EmptyState
        icon={<Webhook size={28} aria-hidden />}
        title={w.loadFailed}
        message={describeError(query.error, m)}
        action={
          <Button tone="prominent" onClick={() => void query.refetch()}>
            {m.common.tryAgain}
          </Button>
        }
      />
    );
  }

  const endpoints = query.data.endpoints;

  return (
    <Section title={w.title} description={w.description}>
      <div className="flex items-center justify-between gap-2 pb-1">
        {actionError === null ? (
          <span />
        ) : (
          <StatusMessage tone="error">{actionError}</StatusMessage>
        )}
        <Button tone="prominent" icon={<Plus size={14} aria-hidden />} onClick={openCreate}>
          {w.addButton}
        </Button>
      </div>

      {endpoints.length === 0 ? (
        <Card className="p-4">
          <EmptyState
            icon={<Webhook size={28} aria-hidden />}
            title={w.emptyTitle}
            message={w.emptyMessage}
          />
        </Card>
      ) : (
        <Card className="divide-y divide-separator">
          {endpoints.map((endpoint) => {
            const testOutcome = testResults[endpoint.id];
            return (
              <div key={endpoint.id} className="flex flex-col gap-2 p-3 sm:p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text">{endpoint.name}</span>
                      <span className="rounded bg-well px-1.5 py-0.5 text-caption text-text-secondary">
                        {endpoint.method}
                      </span>
                      <span
                        className={
                          endpoint.enabled
                            ? 'text-caption text-up'
                            : 'text-caption text-text-secondary'
                        }
                      >
                        {endpoint.enabled ? w.enabled : w.disabled}
                      </span>
                      {endpoint.secret.isSet ? (
                        <span className="text-caption text-text-secondary">{w.secretSaved}</span>
                      ) : null}
                    </div>
                    <p className="truncate text-caption text-text-secondary">
                      {redactUrl(replaceSecret(endpoint.url, 'x'))}
                    </p>
                    {endpoint.description === undefined ? null : (
                      <p className="text-caption text-text-tertiary">{endpoint.description}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      icon={<Send size={13} aria-hidden />}
                      busy={testingId === endpoint.id}
                      onClick={() => testMutation.mutate(endpoint.id)}
                    >
                      {w.testButton}
                    </Button>
                    <Button
                      tone="quiet"
                      aria-label={w.editAria(endpoint.name)}
                      icon={<Pencil size={13} aria-hidden />}
                      onClick={() => openEdit(endpoint)}
                    >
                      {m.alerts.actions.edit}
                    </Button>
                    <Button
                      tone="destructive"
                      aria-label={w.deleteAria(endpoint.name)}
                      icon={<Trash2 size={13} aria-hidden />}
                      onClick={() => setDeleting(endpoint)}
                    >
                      {m.alerts.actions.delete}
                    </Button>
                  </div>
                </div>
                {testOutcome === undefined ? null : (
                  <StatusMessage tone={testOutcome.tone}>{testOutcome.text}</StatusMessage>
                )}
              </div>
            );
          })}
        </Card>
      )}

      <WebhookDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        {...(editing === undefined ? {} : { endpoint: editing })}
      />

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setDeleting(null);
        }}
        title={w.deleteTitle}
        message={deleting === null ? '' : w.deleteMessage(deleting.name)}
        action={m.alerts.actions.delete}
        destructive
        busy={deleteMutation.isPending}
        onAction={() => {
          if (deleting !== null) deleteMutation.mutate(deleting);
        }}
      />
    </Section>
  );
}

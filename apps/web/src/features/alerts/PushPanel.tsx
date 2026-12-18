// Web Push device subscription panel: enables push on this browser with the server's VAPID key,
// explains refused permissions or unsupported browsers plainly, and lists/tests/removes devices.
import type { EntityId } from '@md/protocol/base';
import type { PushDevice, PushTestResult } from '@md/protocol/push';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Send, Smartphone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, type Messages, useMessages } from '../../i18n/index.ts';
import {
  enableWebPush,
  getPushSupport,
  type PushEnvironment,
  unsubscribeBrowserPush,
} from '../../pwa/push.ts';
import { Button } from '../../ui/Button.tsx';
import { Card, Section } from '../../ui/Card.tsx';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { useTimeZone } from '../settings/zone.ts';
import { formatTimestamp, PUSH_DEVICES_KEY, pushDevicesQuery } from './api.ts';

export interface PushPanelProps {
  readonly pushEnv?: PushEnvironment;
}

function testOutcomeMessage(
  result: PushTestResult,
  m: Messages,
): {
  readonly tone: 'neutral' | 'error';
  readonly text: string;
} {
  switch (result.outcome) {
    case 'delivered':
      return { tone: 'neutral', text: m.alerts.push.testDelivered };
    case 'expired':
      return {
        tone: 'error',
        text: m.alerts.push.testExpired,
      };
    case 'failed':
      return { tone: 'error', text: result.message };
  }
}

export function PushPanel({ pushEnv }: PushPanelProps) {
  const m = useMessages();
  const p = m.alerts.push;
  const zone = useTimeZone();
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery(pushDevicesQuery(api));
  const support = getPushSupport(pushEnv, m);

  const [deviceName, setDeviceName] = useState('');
  const [enabling, setEnabling] = useState(false);
  const [pushMessage, setPushMessage] = useState<{
    readonly tone: 'neutral' | 'error';
    readonly text: string;
  } | null>(null);
  const [testingId, setTestingId] = useState<EntityId | null>(null);
  const [deviceNotices, setDeviceNotices] = useState<
    Readonly<Record<EntityId, { readonly tone: 'neutral' | 'error'; readonly text: string }>>
  >({});
  const [removing, setRemoving] = useState<PushDevice | null>(null);

  const handleEnable = async () => {
    setEnabling(true);
    setPushMessage(null);
    const result = await enableWebPush(api, {
      ...(deviceName.trim().length > 0 ? { name: deviceName.trim() } : {}),
      ...(pushEnv === undefined ? {} : { env: pushEnv }),
      messages: m,
    });
    setEnabling(false);
    if (!result.ok) {
      setPushMessage({ tone: 'error', text: result.error.message });
      return;
    }
    setDeviceName('');
    setPushMessage({
      tone: 'neutral',
      text: p.enabledFor(result.device.name),
    });
    await queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_KEY });
  };

  const testMutation = useMutation({
    mutationFn: (id: EntityId) => api.call(API_ROUTES.push.test, { params: { id } }),
    onMutate: (id) => setTestingId(id),
    onSuccess: async (result, id) => {
      setDeviceNotices((prev) => ({ ...prev, [id]: testOutcomeMessage(result, m) }));
      await queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_KEY });
    },
    onError: (error, id) => {
      setDeviceNotices((prev) => ({
        ...prev,
        [id]: {
          tone: 'error',
          text: describeError(error, m),
        },
      }));
    },
    onSettled: () => setTestingId(null),
  });

  const removeMutation = useMutation({
    mutationFn: async (device: PushDevice) => {
      await api.call(API_ROUTES.push.remove, { params: { id: device.id } });
      await unsubscribeBrowserPush(pushEnv);
    },
    onSuccess: async () => {
      setRemoving(null);
      await queryClient.invalidateQueries({ queryKey: PUSH_DEVICES_KEY });
    },
    onError: (error) => {
      setRemoving(null);
      setPushMessage({
        tone: 'error',
        text: describeError(error, m),
      });
    },
  });

  return (
    <div className="flex flex-col gap-6">
      <Section title={p.thisDeviceTitle} description={p.thisDeviceDescription}>
        <Card className="flex flex-col gap-3 p-4">
          {!support.supported ? (
            <StatusMessage tone="error">{support.message}</StatusMessage>
          ) : (
            <>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <TextField
                  label={p.deviceNameLabel}
                  value={deviceName}
                  onChange={(event) => setDeviceName(event.target.value)}
                  placeholder={p.deviceNamePlaceholder}
                  className="flex-1"
                />
                <Button
                  tone="prominent"
                  icon={<Bell size={14} aria-hidden />}
                  busy={enabling}
                  onClick={() => void handleEnable()}
                >
                  {p.turnOnButton}
                </Button>
              </div>
              {support.permission === 'denied' && pushMessage === null ? (
                <StatusMessage tone="error">{p.permissionDeniedNote}</StatusMessage>
              ) : null}
            </>
          )}
          {pushMessage === null ? null : (
            <StatusMessage tone={pushMessage.tone}>{pushMessage.text}</StatusMessage>
          )}
        </Card>
      </Section>

      <Section title={p.registeredDevicesTitle}>
        {query.isPending ? (
          <div className="flex items-center justify-center py-8">
            <LoadingIndicator size={24} label={p.loadingDevices} />
          </div>
        ) : query.isError ? (
          <EmptyState
            icon={<Smartphone size={28} aria-hidden />}
            title={p.loadFailed}
            message={describeError(query.error, m)}
            action={
              <Button tone="prominent" onClick={() => void query.refetch()}>
                {m.common.tryAgain}
              </Button>
            }
          />
        ) : query.data.devices.length === 0 ? (
          <Card className="p-4">
            <EmptyState
              icon={<Smartphone size={28} aria-hidden />}
              title={p.emptyTitle}
              message={p.emptyMessage}
            />
          </Card>
        ) : (
          <Card className="divide-y divide-separator">
            {query.data.devices.map((device) => {
              const notice = deviceNotices[device.id];
              return (
                <div key={device.id} className="flex flex-col gap-2 p-3 sm:p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-text">{device.name}</p>
                      <p className="text-caption text-text-secondary">
                        {device.service} · {p.addedAt(formatTimestamp(device.createdAt, zone))}
                        {device.lastDeliveredAt === undefined
                          ? ''
                          : p.lastDeliveredAt(formatTimestamp(device.lastDeliveredAt, zone))}
                      </p>
                      {device.lastFailure === undefined ? null : (
                        <p className="text-caption text-down">
                          {p.lastFailureAt(formatTimestamp(device.lastFailure.at, zone))}{' '}
                          {device.lastFailure.message}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        icon={<Send size={13} aria-hidden />}
                        busy={testingId === device.id}
                        onClick={() => testMutation.mutate(device.id)}
                      >
                        {p.testButton}
                      </Button>
                      <Button
                        tone="destructive"
                        aria-label={p.removeAria(device.name)}
                        icon={<Trash2 size={13} aria-hidden />}
                        onClick={() => setRemoving(device)}
                      >
                        {m.common.remove}
                      </Button>
                    </div>
                  </div>
                  {notice === undefined ? null : (
                    <StatusMessage tone={notice.tone}>{notice.text}</StatusMessage>
                  )}
                </div>
              );
            })}
          </Card>
        )}
      </Section>

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setRemoving(null);
        }}
        title={p.removeTitle}
        message={removing === null ? '' : p.removeMessage(removing.name)}
        action={m.common.remove}
        destructive
        busy={removeMutation.isPending}
        onAction={() => {
          if (removing !== null) removeMutation.mutate(removing);
        }}
      />
    </div>
  );
}

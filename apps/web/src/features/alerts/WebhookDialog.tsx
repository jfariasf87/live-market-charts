// Webhook endpoint create/edit dialog with client-side policy validation (`@md/core/webhook/policy`).
import { checkEndpoint } from '@md/core/webhook/policy';
import { API_ROUTES } from '@md/protocol/rest';
import type { WebhookEndpoint, WebhookHeader, WebhookMethod } from '@md/protocol/webhook';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type FormEvent, useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, describeErrorCode, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { WEBHOOKS_KEY } from './api.ts';

export interface WebhookDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly endpoint?: WebhookEndpoint;
}

class WebhookValidationError extends Error {}

export function WebhookDialog({ open, onOpenChange, endpoint }: WebhookDialogProps) {
  const m = useMessages();
  const d = m.alerts.webhooks.dialog;
  const api = useApi();
  const queryClient = useQueryClient();

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [url, setUrl] = useState('');
  const [method, setMethod] = useState<WebhookMethod>('POST');
  const [headers, setHeaders] = useState<WebhookHeader[]>([]);
  const [bodyTemplate, setBodyTemplate] = useState('');
  const [isJson, setIsJson] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [secret, setSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setSecret('');
    setClearSecret(false);
    if (endpoint !== undefined) {
      setName(endpoint.name);
      setDescription(endpoint.description ?? '');
      setUrl(endpoint.url);
      setMethod(endpoint.method);
      setHeaders([...endpoint.headers]);
      setBodyTemplate(endpoint.bodyTemplate ?? '');
      setIsJson(endpoint.isJson);
      setEnabled(endpoint.enabled);
    } else {
      setName('');
      setDescription('');
      setUrl('');
      setMethod('POST');
      setHeaders([]);
      setBodyTemplate('');
      setIsJson(false);
      setEnabled(true);
    }
  }, [open, endpoint]);

  const saveMutation = useMutation({
    mutationFn: async () => {
      const trimmedName = name.trim();
      if (trimmedName.length === 0) {
        throw new WebhookValidationError(d.nameRequired);
      }
      const trimmedUrl = url.trim();
      const nonEmptyHeaders = headers.filter(
        (header) => header.name.trim().length > 0 || header.value.trim().length > 0,
      );
      const policy = checkEndpoint({ url: trimmedUrl, headers: nonEmptyHeaders });
      if (!policy.ok) {
        throw new WebhookValidationError(describeErrorCode(policy.code, m));
      }
      const hasBody = bodyTemplate.length > 0;
      const effectiveIsJson = hasBody ? isJson : false;

      const common = {
        name: trimmedName,
        ...(description.trim().length > 0 ? { description: description.trim() } : {}),
        url: trimmedUrl,
        method,
        headers: nonEmptyHeaders.map((header) => ({
          name: header.name.trim(),
          value: header.value,
        })),
        ...(hasBody ? { bodyTemplate } : {}),
        isJson: effectiveIsJson,
        enabled,
      };

      if (endpoint === undefined) {
        return api.call(API_ROUTES.webhook.create, {
          body: {
            ...common,
            ...(secret.length > 0 ? { secret } : {}),
          },
        });
      }

      const secretWrite = clearSecret ? null : secret.length > 0 ? secret : undefined;
      return api.call(API_ROUTES.webhook.update, {
        params: { id: endpoint.id },
        body: {
          revision: endpoint.revision,
          ...common,
          ...(secretWrite === undefined ? {} : { secret: secretWrite }),
        },
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: WEBHOOKS_KEY });
      onOpenChange(false);
    },
    onError: (error) => {
      setFormError(
        error instanceof WebhookValidationError ? error.message : describeError(error, m),
      );
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    saveMutation.mutate();
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(520px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">
              {endpoint === undefined ? d.newTitle : d.editTitle}
            </Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {d.description}
            </Dialog.Description>
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <TextField
              label={d.nameLabel}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={d.namePlaceholder}
            />

            <TextField
              label={d.urlLabel}
              type="url"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder={d.urlPlaceholder}
            />

            <div className="flex flex-col gap-1.5">
              <span className="text-body text-text-secondary">{d.methodLabel}</span>
              <Segmented
                label={d.methodLabel}
                value={method}
                onChange={setMethod}
                options={[
                  { value: 'POST', label: 'POST' },
                  { value: 'PUT', label: 'PUT' },
                ]}
              />
            </div>

            <TextField
              label={d.descriptionLabel}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder={d.descriptionPlaceholder}
            />

            <TextField
              label={d.secretLabel}
              secret
              value={secret}
              onChange={(event) => {
                setSecret(event.target.value);
                if (event.target.value.length > 0) setClearSecret(false);
              }}
              placeholder={
                endpoint?.secret.isSet ? d.secretPlaceholderReplace : d.secretPlaceholderNew
              }
              hint={d.secretHint}
            />

            {endpoint?.secret.isSet ? (
              <Switch
                label={d.removeSecretLabel}
                checked={clearSecret}
                onChange={(checked) => {
                  setClearSecret(checked);
                  if (checked) setSecret('');
                }}
              />
            ) : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-body text-text-secondary">{d.customHeaders}</span>
                <Button
                  tone="quiet"
                  icon={<Plus size={14} aria-hidden />}
                  onClick={() => setHeaders((prev) => [...prev, { name: '', value: '' }])}
                >
                  {d.addHeader}
                </Button>
              </div>
              {headers.map((header, index) => (
                <div key={`hdr-${index}`} className="flex items-center gap-2">
                  <input
                    aria-label={d.headerNameAria(index + 1)}
                    value={header.name}
                    placeholder={d.headerNamePlaceholder}
                    onChange={(event) =>
                      setHeaders((prev) =>
                        prev.map((row, idx) =>
                          idx === index ? { ...row, name: event.target.value } : row,
                        ),
                      )
                    }
                    className="h-8 min-w-0 flex-1 rounded-md border border-card-border bg-surface px-2.5 text-text outline-none focus:border-selected-stroke coarse:h-11"
                  />
                  <input
                    aria-label={d.headerValueAria(index + 1)}
                    value={header.value}
                    placeholder={d.headerValuePlaceholder}
                    onChange={(event) =>
                      setHeaders((prev) =>
                        prev.map((row, idx) =>
                          idx === index ? { ...row, value: event.target.value } : row,
                        ),
                      )
                    }
                    className="h-8 min-w-0 flex-1 rounded-md border border-card-border bg-surface px-2.5 text-text outline-none focus:border-selected-stroke coarse:h-11"
                  />
                  <Button
                    tone="quiet"
                    aria-label={d.removeHeaderAria(index + 1)}
                    icon={<Trash2 size={14} aria-hidden />}
                    onClick={() => setHeaders((prev) => prev.filter((_, idx) => idx !== index))}
                  />
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="webhook-body-template" className="text-body text-text-secondary">
                {d.bodyTemplateLabel}
              </label>
              <textarea
                id="webhook-body-template"
                rows={3}
                value={bodyTemplate}
                onChange={(event) => {
                  setBodyTemplate(event.target.value);
                  if (event.target.value.length === 0) setIsJson(false);
                }}
                placeholder={d.bodyTemplatePlaceholder}
                className="rounded-md border border-card-border bg-surface px-2.5 py-1.5 text-text outline-none focus:border-selected-stroke"
              />
              <StatusMessage>{d.bodyTemplateHint}</StatusMessage>
            </div>

            <Switch
              label={d.formatJsonLabel}
              checked={bodyTemplate.length > 0 && isJson}
              disabled={bodyTemplate.length === 0}
              onChange={setIsJson}
            />

            <Switch label={d.enabledLabel} checked={enabled} onChange={setEnabled} />

            {formError === null ? null : <StatusMessage tone="error">{formError}</StatusMessage>}

            <div className="flex justify-end gap-2 pt-1">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button tone="prominent" submit busy={saveMutation.isPending}>
                {endpoint === undefined
                  ? m.alerts.webhooks.addButton
                  : m.alerts.priceDialog.saveAction}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

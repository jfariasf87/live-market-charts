// Settings ▸ Connectors: turn market data connectors on or off immediately, see live health, and
// save write-only API keys (Kalshi optional live stream, Alpaca US stocks, CoinMarketCap indices).
import type { SourceId } from '@md/protocol/base';
import type { ProviderKeys, ProviderStatus } from '@md/protocol/market';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ServerCrash } from 'lucide-react';
import { useId, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { Card } from '../../ui/Card.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { PROVIDER_KEYS_KEY, PROVIDERS_KEY, providerKeysQuery, providersQuery } from './api.ts';
import {
  CONNECTOR_LIST,
  type ConnectorMeta,
  connectorDescription,
  type StatusTone,
  statusPresentation,
} from './connectors.ts';
import { failureMessage } from './messages.ts';

const TONE_CLASS: Readonly<Record<StatusTone, string>> = {
  ok: 'text-up',
  muted: 'text-text-secondary',
  caution: 'text-caution',
  down: 'text-down',
};

function ConnectorRow({
  meta,
  status,
  pending,
  onToggle,
}: {
  readonly meta: ConnectorMeta;
  readonly status: ProviderStatus | undefined;
  readonly pending: boolean;
  readonly onToggle: (enabled: boolean) => void;
}) {
  const m = useMessages();
  const enabled = status?.state !== 'disabled';
  const shown = statusPresentation(status, m);
  const description = connectorDescription(meta.source, m);
  return (
    <div className="flex flex-col gap-1 px-4 py-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <Switch
            label={meta.name}
            description={description}
            checked={enabled}
            disabled={pending}
            onChange={onToggle}
          />
        </div>
        <span className={cx('shrink-0 text-caption', TONE_CLASS[shown.tone])}>{shown.label}</span>
      </div>
    </div>
  );
}

interface TestState {
  readonly pending: boolean;
  readonly ok?: boolean;
  readonly message?: string;
}

function KalshiKeyCard({
  isSet,
  onUpdated,
}: {
  readonly isSet: boolean;
  readonly onUpdated: (keys: ProviderKeys) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const pemInput = useId();
  const [keyId, setKeyId] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const [testState, setTestState] = useState<TestState>({ pending: false });

  const saveIfReady = async () => {
    const cleanId = keyId.trim();
    const cleanKey = privateKey.trim();
    if (cleanId === '' || cleanKey === '' || saving) return;
    setSaving(true);
    setNote(null);
    try {
      const updated = await api.call(API_ROUTES.market.setKalshiKeys, {
        body: { keyId: cleanId, privateKey: cleanKey },
      });
      onUpdated(updated);
      setKeyId('');
      setPrivateKey('');
      setNote({ ok: true, text: m.settings.connectors.kalshi.savedNote });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    setNote(null);
    setTestState({ pending: false });
    try {
      const updated = await api.call(API_ROUTES.market.removeKalshiKeys, {});
      onUpdated(updated);
      setNote({ ok: true, text: m.settings.connectors.kalshi.removedNote });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTestState({ pending: true });
    try {
      const res = await api.call(API_ROUTES.market.testKalshiKeys, {});
      setTestState({
        pending: false,
        ok: res.ok,
        message: res.ok
          ? m.settings.connectors.kalshi.connected
          : m.settings.connectors.connectionFailed,
      });
    } catch (error) {
      setTestState({ pending: false, ok: false, message: failureMessage(error, m) });
    }
  };

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <h3 className="font-medium text-text">{m.settings.connectors.kalshi.title}</h3>
          <p className="text-caption text-text-secondary">
            {m.settings.connectors.kalshi.description}
          </p>
        </div>
        <span className={cx('shrink-0 text-caption', isSet ? 'text-up' : 'text-text-secondary')}>
          {isSet ? m.settings.connectors.saved : m.settings.connectors.notSet}
        </span>
      </div>
      <TextField
        label={m.settings.connectors.kalshi.keyIdLabel}
        secret
        autoComplete="off"
        placeholder={
          isSet
            ? m.settings.connectors.kalshi.keyIdPlaceholderReplace
            : m.settings.connectors.kalshi.keyIdPlaceholderNew
        }
        value={keyId}
        onChange={(event) => setKeyId(event.target.value)}
        onBlur={() => void saveIfReady()}
      />
      <div className="flex flex-col gap-1.5">
        <label htmlFor={pemInput} className="text-body text-text-secondary">
          {m.settings.connectors.kalshi.privateKeyLabel}
        </label>
        <textarea
          id={pemInput}
          rows={3}
          autoComplete="off"
          spellCheck={false}
          placeholder={
            isSet
              ? m.settings.connectors.kalshi.privateKeyPlaceholderReplace
              : m.settings.connectors.kalshi.privateKeyPlaceholderNew
          }
          value={privateKey}
          onChange={(event) => setPrivateKey(event.target.value)}
          onBlur={() => void saveIfReady()}
          className="w-full rounded-md border border-card-border bg-surface px-2.5 py-2 font-mono text-[12px] text-text outline-none placeholder:text-text-tertiary focus:border-selected-stroke"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="quiet"
          disabled={!isSet || testState.pending || saving}
          onClick={() => void test()}
        >
          {testState.pending ? m.settings.connectors.testing : m.settings.connectors.testConnection}
        </Button>
        {isSet ? (
          <Button tone="quiet" disabled={saving} onClick={() => void remove()}>
            {m.common.remove}
          </Button>
        ) : null}
        {note !== null ? (
          <span role="status" className={cx('text-caption', note.ok ? 'text-up' : 'text-down')}>
            {note.text}
          </span>
        ) : null}
        {testState.message !== undefined ? (
          <span
            role="status"
            className={cx('text-caption', testState.ok ? 'text-up' : 'text-down')}
          >
            {testState.message}
          </span>
        ) : null}
      </div>
    </Card>
  );
}

function AlpacaKeyCard({
  isSet,
  onUpdated,
}: {
  readonly isSet: boolean;
  readonly onUpdated: (keys: ProviderKeys) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const [keyId, setKeyId] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const [testState, setTestState] = useState<TestState>({ pending: false });

  const saveIfReady = async () => {
    const cleanId = keyId.trim();
    const cleanSecret = secretKey.trim();
    if (cleanId === '' || cleanSecret === '' || saving) return;
    setSaving(true);
    setNote(null);
    try {
      const updated = await api.call(API_ROUTES.market.setAlpacaKeys, {
        body: { keyId: cleanId, secretKey: cleanSecret },
      });
      onUpdated(updated);
      setKeyId('');
      setSecretKey('');
      setNote({ ok: true, text: m.settings.connectors.savedWithPeriod });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    setNote(null);
    setTestState({ pending: false });
    try {
      const updated = await api.call(API_ROUTES.market.removeAlpacaKeys, {});
      onUpdated(updated);
      setNote({ ok: true, text: m.settings.connectors.removedWithPeriod });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTestState({ pending: true });
    try {
      const res = await api.call(API_ROUTES.market.testAlpacaKeys, {});
      setTestState({
        pending: false,
        ok: res.ok,
        message: res.ok
          ? m.settings.connectors.alpaca.connected
          : m.settings.connectors.connectionFailed,
      });
    } catch (error) {
      setTestState({ pending: false, ok: false, message: failureMessage(error, m) });
    }
  };

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <h3 className="font-medium text-text">{m.settings.connectors.alpaca.title}</h3>
          <p className="text-caption text-text-secondary">
            {m.settings.connectors.alpaca.description}
          </p>
        </div>
        <span className={cx('shrink-0 text-caption', isSet ? 'text-up' : 'text-text-secondary')}>
          {isSet ? m.settings.connectors.saved : m.settings.connectors.notSet}
        </span>
      </div>
      <TextField
        label={m.settings.connectors.alpaca.keyIdLabel}
        secret
        autoComplete="off"
        placeholder={
          isSet
            ? m.settings.connectors.alpaca.keyIdPlaceholderReplace
            : m.settings.connectors.alpaca.keyIdPlaceholderNew
        }
        value={keyId}
        onChange={(event) => setKeyId(event.target.value)}
        onBlur={() => void saveIfReady()}
      />
      <TextField
        label={m.settings.connectors.alpaca.secretLabel}
        secret
        autoComplete="off"
        placeholder={
          isSet
            ? m.settings.connectors.alpaca.secretPlaceholderReplace
            : m.settings.connectors.alpaca.secretPlaceholderNew
        }
        value={secretKey}
        onChange={(event) => setSecretKey(event.target.value)}
        onBlur={() => void saveIfReady()}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="quiet"
          disabled={!isSet || testState.pending || saving}
          onClick={() => void test()}
        >
          {testState.pending ? m.settings.connectors.testing : m.settings.connectors.testConnection}
        </Button>
        {isSet ? (
          <Button tone="quiet" disabled={saving} onClick={() => void remove()}>
            {m.common.remove}
          </Button>
        ) : null}
        {note !== null ? (
          <span role="status" className={cx('text-caption', note.ok ? 'text-up' : 'text-down')}>
            {note.text}
          </span>
        ) : null}
        {testState.message !== undefined ? (
          <span
            role="status"
            className={cx('text-caption', testState.ok ? 'text-up' : 'text-down')}
          >
            {testState.message}
          </span>
        ) : null}
      </div>
    </Card>
  );
}

function CoinMarketCapKeyCard({
  isSet,
  onUpdated,
}: {
  readonly isSet: boolean;
  readonly onUpdated: (keys: ProviderKeys) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const [apiKey, setApiKey] = useState('');
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<{ readonly ok: boolean; readonly text: string } | null>(null);
  const [testState, setTestState] = useState<TestState>({ pending: false });

  const saveIfReady = async () => {
    const clean = apiKey.trim();
    if (clean === '' || saving) return;
    setSaving(true);
    setNote(null);
    try {
      const updated = await api.call(API_ROUTES.market.setCoinMarketCapKey, {
        body: { apiKey: clean },
      });
      onUpdated(updated);
      setApiKey('');
      setNote({ ok: true, text: m.settings.connectors.savedWithPeriod });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    setSaving(true);
    setNote(null);
    setTestState({ pending: false });
    try {
      const updated = await api.call(API_ROUTES.market.removeCoinMarketCapKey, {});
      onUpdated(updated);
      setNote({ ok: true, text: m.settings.connectors.removedWithPeriod });
    } catch (error) {
      setNote({ ok: false, text: failureMessage(error, m) });
    } finally {
      setSaving(false);
    }
  };

  const test = async () => {
    setTestState({ pending: true });
    try {
      const res = await api.call(API_ROUTES.market.testCoinMarketCapKey, {});
      setTestState({
        pending: false,
        ok: res.ok,
        message: res.ok
          ? m.settings.connectors.cmc.connected
          : m.settings.connectors.connectionFailed,
      });
    } catch (error) {
      setTestState({ pending: false, ok: false, message: failureMessage(error, m) });
    }
  };

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <h3 className="font-medium text-text">{m.settings.connectors.cmc.title}</h3>
          <p className="text-caption text-text-secondary">
            {m.settings.connectors.cmc.description}
          </p>
        </div>
        <span className={cx('shrink-0 text-caption', isSet ? 'text-up' : 'text-text-secondary')}>
          {isSet ? m.settings.connectors.saved : m.settings.connectors.notSet}
        </span>
      </div>
      <TextField
        label={m.settings.connectors.cmc.apiKeyLabel}
        secret
        autoComplete="off"
        placeholder={
          isSet
            ? m.settings.connectors.cmc.apiKeyPlaceholderReplace
            : m.settings.connectors.cmc.apiKeyPlaceholderNew
        }
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
        onBlur={() => void saveIfReady()}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          tone="quiet"
          disabled={!isSet || testState.pending || saving}
          onClick={() => void test()}
        >
          {testState.pending ? m.settings.connectors.testing : m.settings.connectors.testConnection}
        </Button>
        {isSet ? (
          <Button tone="quiet" disabled={saving} onClick={() => void remove()}>
            {m.common.remove}
          </Button>
        ) : null}
        {note !== null ? (
          <span role="status" className={cx('text-caption', note.ok ? 'text-up' : 'text-down')}>
            {note.text}
          </span>
        ) : null}
        {testState.message !== undefined ? (
          <span
            role="status"
            className={cx('text-caption', testState.ok ? 'text-up' : 'text-down')}
          >
            {testState.message}
          </span>
        ) : null}
      </div>
    </Card>
  );
}

/** Settings ▸ Connectors section: per-connector on/off switches, live status, and API keys. */
export function ConnectorsSection() {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const providers = useQuery(providersQuery(api));
  const keys = useQuery(providerKeysQuery(api));
  const [toggleError, setToggleError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<SourceId | null>(null);

  const toggle = useMutation({
    mutationFn: ({ source, enabled }: { readonly source: SourceId; readonly enabled: boolean }) =>
      api.call(API_ROUTES.market.setProviderEnabled, {
        params: { source },
        body: { enabled },
      }),
    onMutate: ({ source }) => {
      setToggleError(null);
      setToggling(source);
    },
    onSuccess: (data) => {
      queryClient.setQueryData(PROVIDERS_KEY, data);
    },
    onError: (error) => {
      setToggleError(failureMessage(error, m));
    },
    onSettled: () => {
      setToggling(null);
    },
  });

  if (providers.isPending) {
    return (
      <div className="flex justify-center py-8">
        <LoadingIndicator size={28} label={m.settings.connectors.loading} />
      </div>
    );
  }

  if (providers.isError) {
    return (
      <EmptyState
        icon={<ServerCrash size={28} aria-hidden />}
        title={m.settings.connectors.loadFailed}
        message={failureMessage(providers.error, m)}
        action={<Button onClick={() => void providers.refetch()}>{m.common.tryAgain}</Button>}
      />
    );
  }

  const bySource = new Map<SourceId, ProviderStatus>(
    providers.data.providers.map((item) => [item.source, item]),
  );

  const onKeysUpdated = (updated: ProviderKeys) => {
    queryClient.setQueryData(PROVIDER_KEYS_KEY, updated);
    void queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2">
        <h2 className="px-1 text-[13px] font-semibold tracking-wide text-text-secondary uppercase">
          {m.settings.connectors.marketDataHeading}
        </h2>
        {toggleError !== null ? (
          <p role="alert" className="px-1 text-caption text-down">
            {toggleError}
          </p>
        ) : null}
        <Card className="divide-y divide-separator">
          {CONNECTOR_LIST.map((meta) => (
            <ConnectorRow
              key={meta.source}
              meta={meta}
              status={bySource.get(meta.source)}
              pending={toggling === meta.source}
              onToggle={(enabled) => toggle.mutate({ source: meta.source, enabled })}
            />
          ))}
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="px-1 text-[13px] font-semibold tracking-wide text-text-secondary uppercase">
          {m.settings.connectors.apiKeysHeading}
        </h2>
        <KalshiKeyCard isSet={keys.data?.kalshi.isSet === true} onUpdated={onKeysUpdated} />
        <AlpacaKeyCard isSet={keys.data?.alpaca.isSet === true} onUpdated={onKeysUpdated} />
        <CoinMarketCapKeyCard
          isSet={keys.data?.coin_market_cap.isSet === true}
          onUpdated={onKeysUpdated}
        />
      </section>
    </div>
  );
}

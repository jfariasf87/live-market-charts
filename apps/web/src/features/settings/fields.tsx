// The settings page's controls, each over one field of the settings document: a switch, a row of
// choices, a pull-down, a typed value and the list of time zones. Each shows the field's value (the choice not saved yet,
// else the saved one, else the default), saves as it changes, and says under it how that went:
// saving, saved, or not saved with Try again. A field that is not at its default offers Restore
// default, which writes `null`.

import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS, type SettingsDocument } from '@md/protocol/settings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useApi } from '../../app/services.tsx';
import { SETTINGS_KEY, settingsQuery } from '../../app/settings.ts';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { Switch } from '../../ui/Switch.tsx';
import type { Timer } from '../../ws/socket.ts';
import { failureMessage } from './messages.ts';
import { type FieldStatus, type SettingKey, SettingsWriter, type SettingValue } from './saving.ts';
import { TimeZoneList } from './TimeZoneList.tsx';

const WriterContext = createContext<SettingsWriter | null>(null);

/** Makes the page's writer, and writes what still waits for its pause when the page is left. */
export function SettingsWriterProvider({
  timer,
  children,
}: {
  readonly timer: Timer;
  readonly children: ReactNode;
}) {
  const api = useApi();
  const queryClient = useQueryClient();
  const m = useMessages();
  const messagesRef = useRef(m);
  messagesRef.current = m;
  const [writer] = useState(
    () =>
      new SettingsWriter({
        write: (patch) => api.call(API_ROUTES.settings.update, { body: patch }),
        cached: () => queryClient.getQueryData<SettingsDocument>(SETTINGS_KEY),
        store: (document) => queryClient.setQueryData(SETTINGS_KEY, document),
        timer,
        describe: (error) => failureMessage(error, messagesRef.current),
      }),
  );
  useEffect(() => () => writer.flush(), [writer]);
  return <WriterContext.Provider value={writer}>{children}</WriterContext.Provider>;
}

function useWriter(): SettingsWriter {
  const writer = useContext(WriterContext);
  if (writer === null) throw new Error('A setting needs a SettingsWriterProvider above it.');
  return writer;
}

/** One field: what it shows, how its latest change went, and the ways to change it. */
interface Setting<K extends SettingKey> {
  readonly value: SettingValue<K>;
  readonly status: FieldStatus;
  /** Whether it holds something other than its default. */
  readonly changed: boolean;
  readonly choose: (value: SettingValue<K>) => void;
  readonly later: (value: SettingValue<K>) => void;
  readonly cancel: () => void;
  readonly now: () => void;
  readonly reset: () => void;
  readonly retry: () => void;
}

/** The field `key` of the settings document. */
export function useSetting<K extends SettingKey>(key: K): Setting<K> {
  const writer = useWriter();
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  useSyncExternalStore(writer.subscribe, writer.version);
  const value = writer.value(key, settings.data?.settings ?? {});
  return {
    value,
    status: writer.status(key),
    changed: value !== SETTINGS_DEFAULTS[key],
    choose: (next) => writer.choose(key, next),
    later: (next) => writer.later(key, next),
    cancel: () => writer.cancel(key),
    now: () => writer.now(key),
    reset: () => writer.reset(key),
    retry: () => writer.retry(key),
  };
}

// MARK: The row around a control

/** How the field's latest change went, under its control. */
function FieldNote({
  status,
  onRetry,
}: {
  readonly status: FieldStatus;
  readonly onRetry: () => void;
}) {
  const m = useMessages();
  switch (status.kind) {
    case 'idle':
    case 'waiting':
      return null;
    case 'saving':
      return (
        <p className="flex items-center gap-1.5 text-caption text-text-secondary">
          <LoadingIndicator size={12} />
          {m.common.saving}
        </p>
      );
    case 'saved':
      return (
        <p className="flex items-center gap-1 text-caption text-up">
          <Check size={12} aria-hidden />
          {m.common.saved}
        </p>
      );
    case 'failed':
      return (
        <div className="flex flex-wrap items-center gap-x-2">
          <StatusMessage tone="error">{m.settings.notSaved(status.message)}</StatusMessage>
          <button
            type="button"
            onClick={onRetry}
            className="text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
          >
            {m.common.tryAgain}
          </button>
        </div>
      );
  }
}

/** Restore default, gray and underlined as a link is (DegenView's Appearance ▸ Tabs). */
function RestoreDefault({ onReset }: { readonly onReset: () => void }) {
  const m = useMessages();
  return (
    <button
      type="button"
      onClick={onReset}
      className="self-start text-caption text-text-secondary underline underline-offset-2 hover:text-text coarse:min-h-11"
    >
      {m.settings.restoreDefault}
    </button>
  );
}

/** What a row says about its field besides the control. */
type RowState = Pick<Setting<SettingKey>, 'status' | 'changed' | 'reset' | 'retry'>;

/** A setting's title and hint, its control under them, and how its latest change went. */
function SettingRow({
  title,
  hint,
  labelFor,
  setting,
  busy,
  children,
}: {
  readonly title: string;
  readonly hint?: ReactNode;
  /** The control the title labels, when it is a field. */
  readonly labelFor?: string;
  readonly setting: RowState;
  readonly busy?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 p-4">
      <div className="flex flex-col gap-0.5">
        {labelFor === undefined ? (
          <h3 className="text-body font-medium">{title}</h3>
        ) : (
          <label htmlFor={labelFor} className="text-body font-medium">
            {title}
          </label>
        )}
        {hint === undefined ? null : <p className="text-caption text-text-secondary">{hint}</p>}
      </div>
      {children}
      <FieldNote status={setting.status} onRetry={setting.retry} />
      {setting.changed && !busy ? <RestoreDefault onReset={setting.reset} /> : null}
    </div>
  );
}

// MARK: Controls

/** A switch for a field that is on or off. */
export function SwitchSetting<K extends SettingKey>({
  field,
  title,
  hint,
}: {
  readonly field: K;
  readonly title: string;
  readonly hint?: string;
}) {
  const setting = useSetting(field);
  return (
    <div className="flex flex-col gap-1 px-4 py-2">
      <Switch
        label={title}
        description={hint}
        checked={setting.value === true}
        onChange={(checked) => setting.choose(checked as SettingValue<K>)}
      />
      <FieldNote status={setting.status} onRetry={setting.retry} />
    </div>
  );
}

/** A row of a few short choices. */
export function SegmentedSetting<K extends SettingKey>({
  field,
  title,
  hint,
  options,
  onChosen,
}: {
  readonly field: K;
  readonly title: string;
  readonly hint?: string;
  readonly options: readonly { readonly value: SettingValue<K> & string; readonly label: string }[];
  /** Runs as a choice is made or the default comes back, before it is saved (the theme, at once). */
  readonly onChosen?: (value: SettingValue<K>) => void;
}) {
  const setting = useSetting(field);
  const value = setting.value as SettingValue<K> & string;
  const row: Setting<K> = {
    ...setting,
    reset: () => {
      onChosen?.(SETTINGS_DEFAULTS[field]);
      setting.reset();
    },
  };
  return (
    <SettingRow title={title} hint={hint} setting={row}>
      <div className="max-w-full overflow-x-auto">
        <Segmented<SettingValue<K> & string>
          label={title}
          value={value}
          options={options}
          onChange={(next) => {
            if (next === value) return;
            onChosen?.(next);
            setting.choose(next);
          }}
        />
      </div>
    </SettingRow>
  );
}

const SELECT_BOX =
  'h-8 w-full max-w-sm rounded-md border border-card-border bg-surface px-2 text-text coarse:h-11';

/** A pull-down of many choices. */
export function SelectSetting<K extends SettingKey>({
  field,
  title,
  hint,
  options,
  onChosen,
  prepare,
}: {
  readonly field: K;
  readonly title: string;
  readonly hint?: string;
  readonly options: readonly {
    readonly value: SettingValue<K> & string;
    readonly label: string;
    readonly lang?: string;
    readonly dir?: 'ltr' | 'rtl';
  }[];
  /** Runs as a choice is made or the default comes back, before it is saved. */
  readonly onChosen?: (value: SettingValue<K>) => void;
  readonly prepare?: (value: SettingValue<K>) => Promise<void>;
}) {
  const m = useMessages();
  const setting = useSetting(field);
  const id = useId();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(value: SettingValue<K>, save: () => void): Promise<void> {
    if (loading) return;
    if (prepare !== undefined) {
      setLoading(true);
      setFailed(false);
      try {
        await prepare(value);
      } catch {
        setFailed(true);
        return;
      } finally {
        setLoading(false);
      }
    }
    onChosen?.(value);
    save();
  }
  const row: Setting<K> = {
    ...setting,
    reset: () => void choose(SETTINGS_DEFAULTS[field], setting.reset),
  };
  return (
    <SettingRow title={title} hint={hint} labelFor={id} setting={row} busy={loading}>
      <select
        id={id}
        value={String(setting.value)}
        aria-busy={loading || undefined}
        disabled={loading}
        onChange={(event) => {
          const chosen = options.find((option) => option.value === event.target.value);
          if (chosen !== undefined) {
            void choose(chosen.value, () => setting.choose(chosen.value));
          }
        }}
        className={SELECT_BOX}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} lang={option.lang} dir={option.dir}>
            {option.label}
          </option>
        ))}
      </select>
      {loading ? (
        <LoadingIndicator size={12} label={m.settings.appearance.languageLoading} />
      ) : null}
      {failed ? (
        <StatusMessage tone="error">{m.settings.appearance.languageLoadFailed}</StatusMessage>
      ) : null}
    </SettingRow>
  );
}

/** The zone times are shown in, picked from the searchable list of zones. */
export function TimeZoneSetting({
  title,
  hint,
}: {
  readonly title: string;
  readonly hint: string;
}) {
  const setting = useSetting('timeZone');
  return (
    <SettingRow title={title} hint={hint} setting={setting}>
      <TimeZoneList value={setting.value} onPick={(zone) => setting.choose(zone)} />
    </SettingRow>
  );
}

/** What a typed value reads as: the value, or why it is none. */
export type Reading<V> =
  | { readonly ok: true; readonly value: V }
  | { readonly ok: false; readonly error: string };

/**
 * A typed value: written after a pause in typing, or at once when the field is left or Return is
 * pressed. Text that is no value says why under the field and writes nothing.
 */
export function TextSetting<K extends SettingKey>({
  field,
  title,
  hint,
  read,
  describe,
  placeholder,
}: {
  readonly field: K;
  readonly title: string;
  readonly hint: string;
  /** Reads the text as the field's value. */
  readonly read: (text: string) => Reading<SettingValue<K>>;
  /** A line about a value read, shown in place of the hint. */
  readonly describe?: (value: SettingValue<K>) => string;
  readonly placeholder?: string;
}) {
  const setting = useSetting(field);
  const id = useId();
  const note = `${id}-note`;
  // `null` while the field shows the setting's value; the text as typed once the person types.
  const [text, setText] = useState<string | null>(null);
  const shown = text ?? String(setting.value);
  const reading = read(shown);
  const error = text !== null && !reading.ok ? reading.error : null;
  const line = reading.ok && describe !== undefined ? describe(reading.value) : null;
  const onType = (typed: string) => {
    setText(typed);
    const next = read(typed);
    if (next.ok && next.value !== setting.value) setting.later(next.value);
    else setting.cancel();
  };
  const row: Setting<K> = {
    ...setting,
    reset: () => {
      setText(null);
      setting.reset();
    },
  };
  return (
    <SettingRow title={title} hint={hint} labelFor={id} setting={row}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setting.now();
        }}
        className="flex flex-col gap-1.5"
      >
        <div
          className={cx(
            'flex h-8 w-full max-w-sm items-center rounded-md border bg-surface coarse:h-11',
            error === null
              ? 'border-card-border focus-within:border-selected-stroke'
              : 'border-down',
          )}
        >
          <input
            id={id}
            value={shown}
            placeholder={placeholder}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            aria-invalid={error === null ? undefined : true}
            aria-describedby={error === null && line === null ? undefined : note}
            onChange={(event) => onType(event.target.value)}
            onBlur={() => {
              setting.now();
              if (reading.ok) setText(null);
            }}
            className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-text outline-none placeholder:text-text-tertiary"
          />
        </div>
        {error === null ? (
          line === null ? null : (
            <StatusMessage id={note}>{line}</StatusMessage>
          )
        ) : (
          <StatusMessage tone="error" id={note}>
            {error}
          </StatusMessage>
        )}
      </form>
    </SettingRow>
  );
}

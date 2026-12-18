// Pine alert create/edit dialog: picks a script from the user's saved script library, compiles it
// to discover its `input.*()` declarations, lets the user configure its inputs with `InputsPage`,
// and arms or updates the alert on the server.
import type { PineAlert, PineAlertFrequency } from '@md/protocol/alert';
import {
  type EntityId,
  type MarketRef,
  SOURCE_DISPLAY_NAMES,
  SOURCE_IDS,
  type SourceId,
  type Timeframe,
} from '@md/protocol/base';
import type { CompileResult, InputDefinition, InputValues, Script } from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { type FormEvent, useEffect, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { describeError, useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { Switch } from '../../ui/Switch.tsx';
import { TextField } from '../../ui/TextField.tsx';
import { browserEngine } from '../pine-runtime/engine.ts';
import { InputsPage } from '../pine-settings/InputsPage.tsx';
import { applyEdit, type InputEdit, pruneValues } from '../pine-settings/inputs.ts';
import {
  libraryScriptsQuery,
  PINE_ALERT_TIMEFRAMES,
  PINE_ALERTS_KEY,
  webhooksQuery,
} from './api.ts';

export interface PineAlertDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly alert?: PineAlert;
  readonly initialMarket?: MarketRef;
  readonly initialTimeframe?: Timeframe;
  readonly compileScript?: (source: string) => Promise<CompileResult>;
}

const DEFAULT_MARKET: MarketRef = { source: 'binance', symbol: 'BTCUSDT' };
const SELECT_CLASS =
  'h-8 rounded-md border border-card-border bg-surface px-2.5 text-text outline-none focus:border-selected-stroke coarse:h-11';

type FrequencyOption = 'default' | PineAlertFrequency;

/** Modal form for creating or editing a Pine alert from a library script. */
export function PineAlertDialog({
  open,
  onOpenChange,
  alert,
  initialMarket,
  initialTimeframe,
  compileScript,
}: PineAlertDialogProps) {
  const m = useMessages();
  const d = m.alerts.pineDialog;
  const p = m.alerts.priceDialog;
  const api = useApi();
  const queryClient = useQueryClient();
  const scriptsQuery = useQuery({ ...libraryScriptsQuery(api), enabled: open });
  const webhooks = useQuery({ ...webhooksQuery(api), enabled: open });

  const [selectedScriptId, setSelectedScriptId] = useState<string>('');
  const [loadedScript, setLoadedScript] = useState<Script | null>(null);
  const [scriptName, setScriptName] = useState('');
  const [sourceCode, setSourceCode] = useState('');
  const [inputDefs, setInputDefs] = useState<readonly InputDefinition[]>([]);
  const [inputValues, setInputValues] = useState<InputValues>({});
  const [loadingScript, setLoadingScript] = useState(false);
  const [scriptNotice, setScriptNotice] = useState<string | null>(null);

  const [source, setSource] = useState<SourceId>(
    alert?.market.source ?? initialMarket?.source ?? DEFAULT_MARKET.source,
  );
  const [symbol, setSymbol] = useState(
    alert?.market.symbol ?? initialMarket?.symbol ?? DEFAULT_MARKET.symbol,
  );
  const [timeframe, setTimeframe] = useState<Timeframe>(
    alert?.timeframe ?? initialTimeframe ?? '1h',
  );
  const [frequency, setFrequency] = useState<FrequencyOption>(alert?.frequency ?? 'default');
  const [note, setNote] = useState(alert?.note ?? '');
  const [push, setPush] = useState(alert?.delivery.push ?? true);
  const [webhookIds, setWebhookIds] = useState<EntityId[]>(alert?.delivery.webhookIds ?? []);
  const [formError, setFormError] = useState<string | null>(null);

  const runCompile = async (pineSource: string): Promise<CompileResult | null> => {
    try {
      if (compileScript !== undefined) {
        return await compileScript(pineSource);
      }
      const engine = browserEngine({
        api,
        coarsePointer: globalThis.matchMedia?.('(pointer: coarse)').matches === true,
      });
      return await engine.compile(pineSource);
    } catch {
      return null;
    }
  };

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    setScriptNotice(null);
    if (alert !== undefined) {
      setSelectedScriptId(alert.script?.kind === 'library' ? alert.script.id : '');
      setLoadedScript(null);
      setScriptName(alert.scriptName);
      setSourceCode(alert.source);
      setInputValues({ ...alert.inputs });
      setSource(alert.market.source);
      setSymbol(alert.market.symbol);
      setTimeframe(alert.timeframe);
      setFrequency(alert.frequency ?? 'default');
      setNote(alert.note ?? '');
      setPush(alert.delivery.push);
      setWebhookIds([...alert.delivery.webhookIds]);
      let cancelled = false;
      setLoadingScript(true);
      void runCompile(alert.source).then((compiled) => {
        if (cancelled) return;
        setLoadingScript(false);
        setInputDefs(compiled?.inputs ?? []);
      });
      return () => {
        cancelled = true;
      };
    }

    setSelectedScriptId('');
    setLoadedScript(null);
    setScriptName('');
    setSourceCode('');
    setInputDefs([]);
    setInputValues({});
    setSource(initialMarket?.source ?? DEFAULT_MARKET.source);
    setSymbol(initialMarket?.symbol ?? DEFAULT_MARKET.symbol);
    setTimeframe(initialTimeframe ?? '1h');
    setFrequency('default');
    setNote('');
    setPush(true);
    setWebhookIds([]);
  }, [open, alert, initialMarket, initialTimeframe]);

  const pickScript = async (scriptId: string) => {
    setSelectedScriptId(scriptId);
    setFormError(null);
    setScriptNotice(null);
    if (scriptId === '') {
      setLoadedScript(null);
      setScriptName('');
      setSourceCode('');
      setInputDefs([]);
      setInputValues({});
      return;
    }
    setLoadingScript(true);
    try {
      const full = await api.call(API_ROUTES.pine.get, { params: { id: scriptId } });
      setLoadedScript(full);
      setScriptName(full.name);
      setSourceCode(full.source);
      const compiled = await runCompile(full.source);
      if (compiled !== null) {
        setInputDefs(compiled.inputs);
        setInputValues((prev) => pruneValues(prev, compiled.inputs));
        const firstError = compiled.diagnostics.find((diag) => diag.severity === 'error');
        if (firstError !== undefined) {
          setScriptNotice(d.compileError(firstError.message));
        } else if (compiled.alertSites.length === 0) {
          setScriptNotice(d.noAlertCalls);
        }
      } else {
        setInputDefs([]);
      }
    } catch (error) {
      setFormError(describeError(error, m));
    } finally {
      setLoadingScript(false);
    }
  };

  const onInputEdit = (edit: InputEdit) => {
    setInputValues((prev) => applyEdit(prev, inputDefs, edit));
  };

  const toggleWebhook = (id: EntityId) => {
    setWebhookIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const saveMutation = useMutation({
    mutationFn: async () => {
      const trimmedSymbol = symbol.trim();
      if (trimmedSymbol.length === 0) {
        throw new Error(m.alerts.validation.enterSymbol);
      }
      if (sourceCode.trim().length === 0 || scriptName.trim().length === 0) {
        throw new Error(m.alerts.validation.chooseScript);
      }
      const scriptRef =
        loadedScript !== null ? ({ kind: 'library', id: loadedScript.id } as const) : alert?.script;
      const body = {
        scriptName: scriptName.trim(),
        ...(scriptRef === undefined ? {} : { script: scriptRef }),
        source: sourceCode,
        inputs: pruneValues(inputValues, inputDefs.length > 0 ? inputDefs : []),
        market: { source, symbol: trimmedSymbol },
        timeframe,
        ...(frequency === 'default' ? {} : { frequency }),
        ...(note.trim().length > 0 ? { note: note.trim() } : {}),
        delivery: {
          push,
          webhookIds: [...webhookIds],
        },
      };
      // When inputDefs was not available (e.g. compiler unavailable), preserve any edited inputs.
      const payload = inputDefs.length > 0 ? body : { ...body, inputs: inputValues };
      if (alert === undefined) {
        return api.call(API_ROUTES.alert.createPine, { body: payload });
      }
      return api.call(API_ROUTES.alert.updatePine, {
        params: { id: alert.id },
        body: { revision: alert.revision, ...payload },
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: PINE_ALERTS_KEY });
      onOpenChange(false);
    },
    onError: (error) => {
      if (
        error instanceof Error &&
        (error.message === m.alerts.validation.enterSymbol ||
          error.message === m.alerts.validation.chooseScript)
      ) {
        setFormError(error.message);
      } else {
        setFormError(describeError(error, m));
      }
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);
    saveMutation.mutate();
  };

  const runnableScripts = (scriptsQuery.data?.scripts ?? []).filter(
    (script) => script.kind !== 'library',
  );
  const endpointList = webhooks.data?.endpoints ?? [];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[90dvh] w-[min(520px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">
              {alert === undefined ? d.newTitle : d.editTitle}
            </Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {d.description}
            </Dialog.Description>
          </div>

          <form onSubmit={onSubmit} className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="pine-alert-script" className="text-body text-text-secondary">
                {d.scriptLabel}
              </label>
              {scriptsQuery.isPending ? (
                <div className="flex items-center gap-2 text-caption text-text-secondary">
                  <LoadingIndicator size={14} label={d.loadingScripts} />
                  {d.loadingScriptsEllipsis}
                </div>
              ) : scriptsQuery.isError ? (
                <StatusMessage tone="error">{describeError(scriptsQuery.error, m)}</StatusMessage>
              ) : (
                <select
                  id="pine-alert-script"
                  value={selectedScriptId}
                  onChange={(event) => void pickScript(event.target.value)}
                  className={SELECT_CLASS}
                >
                  <option value="">
                    {alert !== undefined && selectedScriptId === ''
                      ? d.savedSnapshot(alert.scriptName)
                      : d.selectScript}
                  </option>
                  {runnableScripts.map((script) => (
                    <option key={script.id} value={script.id}>
                      {script.name}
                    </option>
                  ))}
                </select>
              )}
              {runnableScripts.length === 0 && !scriptsQuery.isPending && !scriptsQuery.isError ? (
                <StatusMessage>{d.noScripts}</StatusMessage>
              ) : null}
            </div>

            {loadingScript ? (
              <div className="flex items-center gap-2 text-caption text-text-secondary">
                <LoadingIndicator size={14} label={d.readingInputs} />
                {d.readingInputsEllipsis}
              </div>
            ) : null}

            {scriptNotice === null ? null : (
              <StatusMessage tone="error">{scriptNotice}</StatusMessage>
            )}

            {inputDefs.length > 0 ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-body text-text-secondary">{d.scriptInputsHeading}</span>
                <InputsPage
                  inputs={inputDefs}
                  values={inputValues}
                  active={{}}
                  onEdit={onInputEdit}
                />
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor="pine-alert-source" className="text-body text-text-secondary">
                  {p.exchangeLabel}
                </label>
                <select
                  id="pine-alert-source"
                  value={source}
                  onChange={(event) => setSource(event.target.value as SourceId)}
                  className={SELECT_CLASS}
                >
                  {SOURCE_IDS.map((each) => (
                    <option key={each} value={each}>
                      {SOURCE_DISPLAY_NAMES[each]}
                    </option>
                  ))}
                </select>
              </div>
              <TextField
                label={p.symbolLabel}
                value={symbol}
                onChange={(event) => setSymbol(event.target.value)}
                placeholder={p.symbolPlaceholder}
              />
              <div className="flex flex-col gap-1.5">
                <label htmlFor="pine-alert-timeframe" className="text-body text-text-secondary">
                  {d.timeframeLabel}
                </label>
                <select
                  id="pine-alert-timeframe"
                  value={timeframe}
                  onChange={(event) => setTimeframe(event.target.value as Timeframe)}
                  className={SELECT_CLASS}
                >
                  {PINE_ALERT_TIMEFRAMES.map((tf) => (
                    <option key={tf} value={tf}>
                      {tf}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor="pine-alert-frequency" className="text-body text-text-secondary">
                {d.frequencyCapLabel}
              </label>
              <select
                id="pine-alert-frequency"
                value={frequency}
                onChange={(event) => setFrequency(event.target.value as FrequencyOption)}
                className={SELECT_CLASS}
              >
                <option value="default">{m.alerts.frequency.scriptDefault}</option>
                <option value="once">{m.alerts.frequency.once}</option>
                <option value="once_per_bar">{m.alerts.frequency.oncePerBar}</option>
                <option value="once_per_bar_close">{m.alerts.frequency.oncePerBarClose}</option>
              </select>
            </div>

            <TextField
              label={p.noteLabel}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={p.notePlaceholder}
            />

            <div className="flex flex-col gap-2 rounded-card border border-card-border bg-card p-3">
              <Switch label={p.pushLabel} checked={push} onChange={setPush} />
              {endpointList.length > 0 ? (
                <div className="flex flex-col gap-1.5 pt-1">
                  <span className="text-caption text-text-secondary">{p.webhooksHeading}</span>
                  {endpointList.map((endpoint) => (
                    <label
                      key={endpoint.id}
                      className="flex min-h-7 items-center gap-2 text-body coarse:min-h-11"
                    >
                      <input
                        type="checkbox"
                        checked={webhookIds.includes(endpoint.id)}
                        onChange={() => toggleWebhook(endpoint.id)}
                      />
                      <span className="truncate">{endpoint.name}</span>
                    </label>
                  ))}
                </div>
              ) : null}
            </div>

            {formError === null ? null : <StatusMessage tone="error">{formError}</StatusMessage>}

            <div className="flex justify-end gap-2 pt-1">
              <Dialog.Close asChild>
                <Button>{m.common.cancel}</Button>
              </Dialog.Close>
              <Button tone="prominent" submit busy={saveMutation.isPending}>
                {alert === undefined ? d.createAction : p.saveAction}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

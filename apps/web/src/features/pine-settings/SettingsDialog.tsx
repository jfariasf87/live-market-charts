// Ported from DegenView src/ui/pine/settings_popover.rs (`PineSettingsPopover::show`,
// `page_content`, `footer`) (GPL-3.0-only).
// One script's settings on the chart: its Inputs and its Style, with Apply and Cancel so the script
// does not run again on every keystroke. The inputs come from compiling the instance's source; the
// style rows from its last run's output, read again when the run restarts. Only a script with both
// kinds of setting shows the tabs, each with how many settings it holds. Reset to Defaults clears
// the inputs, Reset Style the style choices. Applying new inputs runs the script again; style
// choices alone restyle what it drew.
import type { PineInstanceConfig } from '@md/protocol/layout';
import type { CompileResult, StyleOverrides, StyleRow } from '@md/protocol/pine';
import { Dialog } from 'radix-ui';
import { useEffect, useState } from 'react';
import { useLayout } from '../../app/media.ts';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Segmented } from '../../ui/Segmented.tsx';
import type { RuntimeEngine } from '../pine-runtime/engine.ts';
import { InputsPage } from './InputsPage.tsx';
import { applyEdit } from './inputs.ts';
import { StylePage } from './StylePage.tsx';
import { appliedInstance, dialogTitle, type Page, visiblePage } from './settings.ts';

/** What the dialog reads a script's settings from: the chart's runs. */
export interface SettingsSource {
  engine(): Pick<RuntimeEngine, 'compile' | 'inputActivity'>;
  styleRows(id: string): Promise<StyleRow[]>;
}

export interface SettingsDialogProps {
  readonly instance: PineInstanceConfig;
  readonly source: SettingsSource;
  /** The instance's run; a new one (a restart) reads the style rows again. */
  readonly epoch: number | null;
  readonly onApply: (next: PineInstanceConfig) => void;
  /**
   * Applies the settings and asks the chart for one input, a time or a price, picked on it; absent,
   * no input offers a pick.
   */
  readonly onPick?: (next: PineInstanceConfig, inputId: string) => void;
  readonly onClose: () => void;
}

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'ready'; readonly compiled: CompileResult };

/** The dialog. */
export function SettingsDialog({
  instance,
  source,
  epoch,
  onApply,
  onPick,
  onClose,
}: SettingsDialogProps) {
  const m = useMessages();
  const s = m.pineSettings;
  const phone = useLayout() === 'phone';
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [rows, setRows] = useState<readonly StyleRow[]>([]);
  const [inputs, setInputs] = useState(instance.inputs);
  const [style, setStyle] = useState<StyleOverrides>(instance.styleOverrides);
  const [chosen, setChosen] = useState<Page>('inputs');
  const [active, setActive] = useState<Readonly<Record<string, boolean>>>({});

  useEffect(() => {
    let current = true;
    setLoaded({ kind: 'loading' });
    source
      .engine()
      .compile(instance.source)
      .then(
        (compiled) => current && setLoaded({ kind: 'ready', compiled }),
        () => current && setLoaded({ kind: 'failed' }),
      );
    return () => {
      current = false;
    };
    // `attempt` asks again after a failure.
  }, [source, instance.source, attempt]);

  useEffect(() => {
    let current = true;
    void source.styleRows(instance.id).then((next) => {
      if (current) setRows(next);
    });
    return () => {
      current = false;
    };
    // A new run of the script (`epoch`) may draw other outputs.
  }, [source, instance.id, epoch]);

  const schema = loaded.kind === 'ready' ? loaded.compiled.inputs : [];
  const conditional = schema.some((input) => input.hasActiveCondition);
  useEffect(() => {
    if (!conditional) {
      setActive({});
      return;
    }
    let current = true;
    void source
      .engine()
      .inputActivity(instance.source, inputs)
      .then(
        (next) => current && setActive(next),
        () => current && setActive({}),
      );
    return () => {
      current = false;
    };
  }, [source, instance.source, inputs, conditional]);

  const hasInputs = schema.length > 0;
  const hasStyle = rows.length > 0;
  const page = visiblePage(hasInputs, hasStyle, chosen);
  const title =
    loaded.kind === 'ready' ? dialogTitle(loaded.compiled.declaration, m) : instance.name;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content
          onEscapeKeyDown={(event) => {
            if (event.target instanceof HTMLElement && event.target.hasAttribute('data-editing')) {
              event.preventDefault();
            }
          }}
          className={cx(
            'fixed z-50 flex flex-col gap-3 bg-surface p-4 text-text outline-none',
            phone
              ? 'inset-0 pt-[max(16px,env(safe-area-inset-top))] pb-[max(16px,env(safe-area-inset-bottom))]'
              : 'top-1/2 inset-x-0 mx-auto max-h-[calc(100dvh-48px)] w-[min(440px,calc(100vw-32px))] -translate-y-1/2 rounded-card shadow-float',
          )}
        >
          <Dialog.Title className="text-body font-semibold">{title}</Dialog.Title>
          <Dialog.Description className="sr-only">{s.description}</Dialog.Description>
          {hasInputs && hasStyle ? (
            <Segmented
              label={s.tabsLabel}
              value={page}
              options={[
                { value: 'inputs', label: s.inputsTab(schema.length) },
                { value: 'style', label: s.styleTab(rows.length) },
              ]}
              onChange={setChosen}
            />
          ) : null}
          <div className="min-h-0 overflow-y-auto overscroll-contain sm:max-h-[320px]">
            {loaded.kind === 'loading' ? (
              <div className="flex justify-center py-6">
                <LoadingIndicator size={24} label={s.loading} />
              </div>
            ) : loaded.kind === 'failed' ? (
              <div className="flex flex-col items-center gap-2 py-6 text-center text-text-secondary">
                <p>{s.loadFailed}</p>
                <Button onClick={() => setAttempt((count) => count + 1)}>
                  {m.common.tryAgain}
                </Button>
              </div>
            ) : !hasInputs && !hasStyle ? (
              <p className="text-text-secondary">{s.empty}</p>
            ) : page === 'style' ? (
              <StylePage rows={rows} style={style} onChange={setStyle} />
            ) : (
              <InputsPage
                inputs={schema}
                values={inputs}
                active={active}
                onEdit={(edit) => setInputs((values) => applyEdit(values, schema, edit))}
                {...(onPick === undefined
                  ? {}
                  : {
                      onPick: (inputId: string) => {
                        onPick(appliedInstance(instance, inputs, schema, style, rows), inputId);
                        onClose();
                      },
                    })}
              />
            )}
          </div>
          <div className="flex items-center gap-2">
            {page === 'style' && hasStyle ? (
              <Button disabled={Object.keys(style).length === 0} onClick={() => setStyle({})}>
                {s.resetStyle}
              </Button>
            ) : hasInputs ? (
              <Button
                disabled={Object.keys(inputs).length === 0}
                onClick={() => setInputs((values) => applyEdit(values, schema, { kind: 'reset' }))}
              >
                {s.resetDefaults}
              </Button>
            ) : null}
            <span className="flex-1" />
            <Dialog.Close asChild>
              <Button>{m.common.cancel}</Button>
            </Dialog.Close>
            <Button
              tone="prominent"
              disabled={loaded.kind !== 'ready'}
              onClick={() => {
                onApply(appliedInstance(instance, inputs, schema, style, rows));
                onClose();
              }}
            >
              {s.apply}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

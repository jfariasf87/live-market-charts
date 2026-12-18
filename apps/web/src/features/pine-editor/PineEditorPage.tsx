// The Pine editor page (`/pine`): script library beside a CodeMirror 6 editor with syntax
// colouring, completion, indentation, live diagnostics, per-device draft persistence, saving
// (button and Ctrl+S / Cmd+S), Add to chart on the active layout's active chart, and a strategy
// report over the active chart's market and timeframe.
import { type EntityId, SOURCE_DISPLAY_NAMES } from '@md/protocol/base';
import type {
  BuiltinCatalog,
  CompileResult,
  Diagnostic,
  Script,
  ScriptSummary,
  ScriptType,
  StrategyReport,
} from '@md/protocol/pine';
import { API_ROUTES } from '@md/protocol/rest';
import { SETTINGS_DEFAULTS } from '@md/protocol/settings';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Code2,
  PanelLeft,
  Play,
  Plus,
  RotateCcw,
  Save,
  ServerCrash,
  TriangleAlert,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLayout, useMediaQuery, useResolvedTheme } from '../../app/media.ts';
import { useApi } from '../../app/services.tsx';
import { settingsQuery } from '../../app/settings.ts';
import { useMessages } from '../../i18n/index.ts';
import { Banner } from '../../ui/Banner.tsx';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { TextLink } from '../../ui/TextLink.tsx';
import { DEFAULT_MARKET, isV1ChartType } from '../chart/params.ts';
import { LayoutProvider, useLayoutSession } from '../layout/context.tsx';
import { activeChartOf } from '../layout/session.ts';
import { browserEngine, type RuntimeEngine } from '../pine-runtime/engine.ts';
import { addScriptToActiveChart, evaluateAddToChart } from './addToChart.ts';
import {
  type PineEditorSeams,
  SCRIPTS_KEY,
  scriptDetailKey,
  scriptDetailQuery,
  scriptListQuery,
  sortScriptsByName,
} from './api.ts';
import { EMPTY_CATALOG } from './catalog.ts';
import { computeDiff, isDraftDirty, normalizeLf } from './diff.ts';
import { type DraftMap, DraftStore } from './drafts.ts';
import { classifyLibraryError, classifySaveError, type PineEditorError } from './errors.ts';
import { LibrarySidebar } from './LibrarySidebar.tsx';
import {
  type CursorPosition,
  PineCodeEditor,
  type PineCodeEditorHandle,
} from './PineCodeEditor.tsx';
import { ProblemsPanel } from './ProblemsPanel.tsx';
import {
  combinedProblems,
  countSeverities,
  relocateDiagnostics,
  runtimeProblems,
} from './problems.ts';
import { DeleteScriptDialog, NewScriptDialog, RenameScriptDialog } from './ScriptDialogs.tsx';
import { StrategyReportPanel } from './StrategyReportPanel.tsx';
import { runStrategyReport } from './strategyRunner.ts';
import { scriptKindLabel, scriptTemplate } from './templates.ts';

type DrawerTab = 'problems' | 'report';

interface StrategyRunState {
  readonly scriptId: EntityId;
  readonly source: string;
  readonly running: boolean;
  readonly report: StrategyReport | null;
  readonly bars: number;
  readonly error: PineEditorError | null;
  readonly runtimeDiagnostic: Diagnostic | null;
}

function PineEditorWorkspace({ seams }: { readonly seams?: PineEditorSeams }) {
  const m = useMessages();
  const pe = m.pineEditor;
  const api = useApi();
  const queryClient = useQueryClient();
  const layoutMode = useLayout();
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const resolvedTheme = useResolvedTheme();
  const { session: layoutSession, state: layoutState } = useLayoutSession();
  const activeChart = activeChartOf(layoutState);

  const engineRef = useRef<RuntimeEngine | null>(null);
  const getEngine = useCallback((): RuntimeEngine => {
    if (engineRef.current !== null) return engineRef.current;
    const made = seams?.engine?.() ?? browserEngine({ api, coarsePointer });
    engineRef.current = made;
    return made;
  }, [api, coarsePointer, seams]);

  const [catalog, setCatalog] = useState<BuiltinCatalog>(EMPTY_CATALOG);
  useEffect(() => {
    let cancelled = false;
    const loadCatalog = async () => {
      try {
        const loaded = await getEngine().catalog();
        if (!cancelled) setCatalog(loaded);
      } catch {
        // Without the engine's catalog the editor still edits and checks; it only colours and
        // completes no builtin names.
      }
    };
    void loadCatalog();
    return () => {
      cancelled = true;
    };
  }, [getEngine]);

  // Persistent per-device draft store.
  const [draftStore] = useState(
    () =>
      new DraftStore({
        ...(seams?.storage === undefined ? {} : { storage: seams.storage }),
        ...(seams?.now === undefined ? {} : { now: seams.now }),
      }),
  );
  const [drafts, setDrafts] = useState<DraftMap>(() => draftStore.all());
  const [selectedId, setSelectedId] = useState<EntityId | null>(() => draftStore.openId());
  const [libraryOpen, setLibraryOpen] = useState(() => layoutMode === 'desktop');

  // Dialogs and notices.
  const [newDialogOpen, setNewDialogOpen] = useState(false);
  const [renamingScript, setRenamingScript] = useState<ScriptSummary | null>(null);
  const [deletingScript, setDeletingScript] = useState<ScriptSummary | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<PineEditorError | null>(null);
  const [saveError, setSaveError] = useState<PineEditorError | null>(null);
  const [chartNotice, setChartNotice] = useState<
    | { readonly kind: 'added'; readonly message: string }
    | { readonly kind: 'error'; readonly error: PineEditorError }
    | null
  >(null);
  const [addingToChart, setAddingToChart] = useState(false);

  // Editor & drawer state.
  const editorRef = useRef<PineCodeEditorHandle | null>(null);
  const [cursor, setCursor] = useState<CursorPosition>({ line: 1, column: 1, offset: 0 });
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('problems');
  const [compiled, setCompiled] = useState<{
    readonly scriptId: EntityId;
    readonly source: string;
    readonly result: CompileResult;
  } | null>(null);
  const compileSeqRef = useRef(0);

  const [strategyRun, setStrategyRun] = useState<StrategyRunState | null>(null);
  const strategyAbortRef = useRef<AbortController | null>(null);
  const autoRanKeyRef = useRef<string | null>(null);

  const listQuery = useQuery(scriptListQuery(api));
  const scripts = listQuery.data?.scripts ?? [];

  const selectScript = useCallback(
    (id: EntityId | null) => {
      setSelectedId(id);
      draftStore.setOpenId(id);
      setSaveError(null);
      setChartNotice(null);
    },
    [draftStore],
  );

  // Prune drafts for deleted scripts and auto-select an available script when none is open.
  useEffect(() => {
    if (!listQuery.isSuccess) return;
    const validIds = new Set(scripts.map((script) => script.id));
    draftStore.prune(validIds);
    setDrafts(draftStore.all());

    if (scripts.length === 0) {
      if (selectedId !== null) selectScript(null);
      return;
    }
    if (selectedId === null || !validIds.has(selectedId)) {
      const sorted = sortScriptsByName(scripts);
      const first = sorted[0];
      if (first !== undefined) selectScript(first.id);
    }
  }, [listQuery.isSuccess, scripts, selectedId, draftStore, selectScript]);

  const detailQuery = useQuery({
    ...scriptDetailQuery(api, selectedId ?? ''),
    enabled: selectedId !== null,
  });

  const openScript: Script | null =
    selectedId !== null && detailQuery.data?.id === selectedId ? detailQuery.data : null;

  const savedSource = openScript === null ? '' : normalizeLf(openScript.source);
  const displayedSource = openScript === null ? '' : (drafts[openScript.id]?.source ?? savedSource);
  const dirty = openScript !== null && isDraftDirty(savedSource, displayedSource);
  const diff = useMemo(
    () => (openScript === null ? null : computeDiff(savedSource, displayedSource)),
    [openScript, savedSource, displayedSource],
  );

  const activeCompile =
    openScript !== null &&
    compiled !== null &&
    compiled.scriptId === openScript.id &&
    compiled.source === displayedSource
      ? compiled.result
      : null;

  const compileDiagnostics = useMemo(
    () =>
      activeCompile === null ? [] : relocateDiagnostics(displayedSource, activeCompile.diagnostics),
    [activeCompile, displayedSource],
  );

  const effectiveKind: ScriptType | null = useMemo(() => {
    if (openScript === null) return null;
    if (activeCompile === null) return openScript.kind;
    const missingDecl = activeCompile.diagnostics.some((d) => d.code === 'PINE3001');
    return missingDecl ? openScript.kind : activeCompile.declaration.scriptType;
  }, [openScript, activeCompile]);

  const activeStrategyState =
    openScript !== null && strategyRun !== null && strategyRun.scriptId === openScript.id
      ? strategyRun
      : null;

  const runtimeDiags = useMemo(
    () =>
      runtimeProblems(
        compileDiagnostics,
        activeStrategyState?.source === displayedSource
          ? (activeStrategyState.runtimeDiagnostic ?? null)
          : null,
      ),
    [compileDiagnostics, activeStrategyState, displayedSource],
  );

  const problems = useMemo(
    () => combinedProblems(compileDiagnostics, runtimeDiags),
    [compileDiagnostics, runtimeDiags],
  );
  const severityCounts = useMemo(() => countSeverities(problems), [problems]);

  // Compile callback handed to CodeMirror's linter (`diagnose` never rejects).
  const compileAndRecord = useCallback(
    async (scriptId: EntityId, source: string): Promise<Diagnostic[]> => {
      const seq = compileSeqRef.current + 1;
      compileSeqRef.current = seq;
      try {
        const result = await getEngine().compile(source);
        const relocated = relocateDiagnostics(source, result.diagnostics);
        if (compileSeqRef.current === seq) {
          setCompiled({ scriptId, source, result: { ...result, diagnostics: relocated } });
        }
        return relocated;
      } catch (error) {
        const fallback: Diagnostic = {
          code: 'PINE5103',
          severity: 'error',
          category: 'runtime',
          message:
            error instanceof Error && error.message !== ''
              ? error.message
              : pe.errors.couldNotCheck,
          range: {
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 1, offset: 0 },
          },
        };
        if (compileSeqRef.current === seq) {
          setCompiled({
            scriptId,
            source,
            result: {
              diagnostics: [fallback],
              declaration: {
                scriptType: openScript?.kind ?? 'indicator',
                pineVersion: null,
                title: openScript?.name ?? '',
                shortTitle: null,
                overlay: false,
                format: null,
                precision: null,
                maxBarsBack: null,
                maxLinesCount: null,
                maxLabelsCount: null,
                maxBoxesCount: null,
                maxPolylinesCount: null,
                behindChart: null,
                strategy: null,
              },
              inputs: [],
              alertSites: [],
            },
          });
        }
        return [fallback];
      }
    },
    [getEngine, openScript?.kind, openScript?.name, pe.errors.couldNotCheck],
  );

  const diagnose = useCallback(
    async (source: string): Promise<Diagnostic[]> => {
      if (selectedId === null) return [];
      return compileAndRecord(selectedId, source);
    },
    [selectedId, compileAndRecord],
  );

  // Compile immediately when a script first opens so its declaration kind and problems appear right away.
  useEffect(() => {
    if (openScript === null) return;
    void compileAndRecord(openScript.id, displayedSource);
    // Run only when opening a script (edits are compiled by CodeMirror's debounced linter).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openScript?.id]);

  // MARK: Library & Save Mutations

  const createMutation = useMutation({
    mutationFn: ({ name, kind }: { readonly name: string; readonly kind: ScriptType }) =>
      api.call(API_ROUTES.pine.create, {
        body: { name, source: scriptTemplate(kind, name) },
      }),
    onSuccess: async (created) => {
      setDialogError(null);
      setNewDialogOpen(false);
      setLibraryNotice(null);
      queryClient.setQueryData(scriptDetailKey(created.id), created);
      await queryClient.invalidateQueries({ queryKey: SCRIPTS_KEY });
      selectScript(created.id);
    },
    onError: (error) => {
      setDialogError(classifyLibraryError(error, pe.errors.actions.create, m).message);
    },
  });

  const renameMutation = useMutation({
    mutationFn: ({ script, name }: { readonly script: ScriptSummary; readonly name: string }) =>
      api.call(API_ROUTES.pine.update, {
        params: { id: script.id },
        body: { revision: script.revision, name },
      }),
    onSuccess: async (updated) => {
      setDialogError(null);
      setRenamingScript(null);
      setLibraryNotice(null);
      queryClient.setQueryData(scriptDetailKey(updated.id), updated);
      await queryClient.invalidateQueries({ queryKey: SCRIPTS_KEY });
    },
    onError: (error) => {
      setDialogError(classifyLibraryError(error, pe.errors.actions.rename, m).message);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (script: ScriptSummary) =>
      api.call(API_ROUTES.pine.duplicate, {
        params: { id: script.id },
        body: {},
      }),
    onSuccess: async (copy) => {
      setLibraryNotice(null);
      queryClient.setQueryData(scriptDetailKey(copy.id), copy);
      await queryClient.invalidateQueries({ queryKey: SCRIPTS_KEY });
      selectScript(copy.id);
    },
    onError: (error) => {
      setLibraryNotice(classifyLibraryError(error, pe.errors.actions.duplicate, m));
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (script: ScriptSummary) =>
      api.call(API_ROUTES.pine.delete, { params: { id: script.id } }),
    onSuccess: async (_data, deleted) => {
      setDeletingScript(null);
      setLibraryNotice(null);
      draftStore.clear(deleted.id);
      setDrafts(draftStore.all());
      queryClient.removeQueries({ queryKey: scriptDetailKey(deleted.id) });
      if (selectedId === deleted.id) {
        const remaining = sortScriptsByName(scripts.filter((item) => item.id !== deleted.id));
        selectScript(remaining[0]?.id ?? null);
      }
      await queryClient.invalidateQueries({ queryKey: SCRIPTS_KEY });
    },
    onError: (error) => {
      setDeletingScript(null);
      setLibraryNotice(classifyLibraryError(error, pe.errors.actions.delete, m));
    },
  });

  const saveMutation = useMutation({
    mutationFn: ({ script, source }: { readonly script: Script; readonly source: string }) =>
      api.call(API_ROUTES.pine.update, {
        params: { id: script.id },
        body: { revision: script.revision, source },
      }),
    onSuccess: async (saved) => {
      setSaveError(null);
      queryClient.setQueryData(scriptDetailKey(saved.id), saved);
      // Clear the local draft only if the user hasn't typed even newer edits while saving.
      const currentDraft = draftStore.get(saved.id);
      if (currentDraft === null || !isDraftDirty(saved.source, currentDraft)) {
        draftStore.clear(saved.id);
        setDrafts(draftStore.all());
      }
      await queryClient.invalidateQueries({ queryKey: SCRIPTS_KEY });
    },
    onError: (error) => {
      // Keep the draft intact so the user never loses unsaved edits.
      setSaveError(classifySaveError(error, m));
    },
  });

  const handleEdit = useCallback(
    (nextSource: string) => {
      if (openScript === null) return;
      draftStore.set(openScript.id, nextSource, openScript.source);
      setDrafts(draftStore.all());
      setSaveError(null);
    },
    [draftStore, openScript],
  );

  const handleSave = useCallback(() => {
    if (openScript === null || saveMutation.isPending) return;
    if (!isDraftDirty(openScript.source, displayedSource)) return;
    saveMutation.mutate({ script: openScript, source: displayedSource });
  }, [openScript, displayedSource, saveMutation]);

  const handleDiscard = useCallback(() => {
    if (openScript === null) return;
    draftStore.clear(openScript.id);
    setDrafts(draftStore.all());
    setSaveError(null);
  }, [draftStore, openScript]);

  const handleReloadSaved = useCallback(() => {
    if (openScript === null) return;
    draftStore.clear(openScript.id);
    setDrafts(draftStore.all());
    setSaveError(null);
    void detailQuery.refetch();
  }, [detailQuery, draftStore, openScript]);

  // Ctrl+S / Cmd+S anywhere on the page, the editor included: its keydown bubbles up here.
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        if (event.key.toLowerCase() === 's') {
          event.preventDefault();
          handleSaveRef.current();
        }
      }
    };
    globalThis.addEventListener('keydown', onKeyDown);
    return () => globalThis.removeEventListener('keydown', onKeyDown);
  }, []);

  // MARK: Add to chart

  const addEligibility = evaluateAddToChart(
    {
      kind: effectiveKind,
      activeChart,
      layoutPhase: layoutState.phase,
    },
    m,
  );

  const handleAddToChart = useCallback(async () => {
    if (openScript === null || effectiveKind === null || addingToChart) return;
    setAddingToChart(true);
    setChartNotice(null);
    try {
      const outcome = await addScriptToActiveChart(
        {
          scriptId: openScript.id,
          name: openScript.name,
          source: displayedSource,
          kind: effectiveKind,
          activeChart,
          layoutPhase: layoutState.phase,
          session: layoutSession,
        },
        m,
      );
      if (!outcome.ok) {
        setChartNotice({ kind: 'error', error: outcome.error });
        return;
      }
      setChartNotice({
        kind: 'added',
        message: pe.addedToChart(
          openScript.name,
          SOURCE_DISPLAY_NAMES[outcome.chart.market.source],
          outcome.chart.market.symbol,
          outcome.chart.timeframe,
        ),
      });
    } finally {
      setAddingToChart(false);
    }
  }, [
    openScript,
    effectiveKind,
    addingToChart,
    displayedSource,
    activeChart,
    layoutState.phase,
    layoutSession,
    m,
    pe,
  ]);

  // MARK: Strategy report run

  const handleRunStrategy = useCallback(async () => {
    if (openScript === null || activeChart === null) return;
    strategyAbortRef.current?.abort();
    const controller = new AbortController();
    strategyAbortRef.current = controller;

    const scriptId = openScript.id;
    const source = displayedSource;

    setStrategyRun((prev) => ({
      scriptId,
      source,
      running: true,
      report: prev?.scriptId === scriptId ? prev.report : null,
      bars: prev?.scriptId === scriptId ? prev.bars : 0,
      error: null,
      runtimeDiagnostic: null,
    }));

    const outcome = await runStrategyReport({
      api,
      engine: getEngine(),
      source,
      market: activeChart.market,
      timeframe: activeChart.timeframe,
      chartType: activeChart.chartType,
      theme: resolvedTheme,
      nowMs: seams?.now?.() ?? Date.now(),
      signal: controller.signal,
      messages: m,
    });

    if (controller.signal.aborted) return;

    if (outcome.kind === 'ok') {
      setStrategyRun({
        scriptId,
        source,
        running: false,
        report: outcome.report,
        bars: outcome.bars,
        error:
          outcome.error === null
            ? null
            : { kind: 'runtime', message: outcome.error.message, diagnostic: outcome.error },
        runtimeDiagnostic: outcome.error,
      });
    } else if (outcome.kind === 'no_report') {
      setStrategyRun({
        scriptId,
        source,
        running: false,
        report: null,
        bars: outcome.bars,
        error: outcome.error,
        runtimeDiagnostic: outcome.error.diagnostic ?? null,
      });
    } else {
      setStrategyRun({
        scriptId,
        source,
        running: false,
        report: null,
        bars: 0,
        error: outcome.error,
        runtimeDiagnostic: outcome.error.diagnostic ?? null,
      });
    }
  }, [api, getEngine, openScript, activeChart, displayedSource, resolvedTheme, seams, m]);

  useEffect(() => () => strategyAbortRef.current?.abort(), []);

  // Automatically run a strategy report once when opening a strategy on a ready active chart.
  const hasCompileErrors = compileDiagnostics.some((d) => d.severity === 'error');
  useEffect(() => {
    if (openScript === null || effectiveKind !== 'strategy' || activeChart === null) return;
    if (hasCompileErrors) return;
    const key = `${openScript.id}:${activeChart.market.source}:${activeChart.market.symbol}:${activeChart.timeframe}`;
    if (autoRanKeyRef.current === key) return;
    autoRanKeyRef.current = key;
    void handleRunStrategy();
  }, [openScript, effectiveKind, activeChart, hasCompileErrors, handleRunStrategy]);

  // Switch away from Report tab when opening a non-strategy script.
  useEffect(() => {
    if (effectiveKind !== 'strategy' && drawerTab === 'report') {
      setDrawerTab('problems');
    }
  }, [effectiveKind, drawerTab]);

  const handleSelectProblem = useCallback((diagnostic: Diagnostic) => {
    editorRef.current?.reveal(diagnostic);
  }, []);

  const showLibraryPanel = layoutMode === 'desktop' || libraryOpen;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-separator bg-chrome px-3 py-1.5 coarse:min-h-14">
        {layoutMode !== 'desktop' ? (
          <Button
            tone="quiet"
            aria-label={libraryOpen ? pe.hideScriptsAria : pe.showScriptsAria}
            icon={<PanelLeft size={15} aria-hidden />}
            onClick={() => setLibraryOpen((value) => !value)}
          >
            {pe.scriptsHeading}
          </Button>
        ) : null}

        <div className="flex min-w-0 items-center gap-2">
          <h1 className="truncate text-body font-semibold text-text">
            {openScript === null ? pe.defaultHeading : openScript.name}
          </h1>
          {openScript !== null && effectiveKind !== null ? (
            <span className="shrink-0 rounded border border-card-border bg-card px-1.5 py-0.5 text-caption text-text-secondary">
              {scriptKindLabel(effectiveKind, m)}
            </span>
          ) : null}
          {dirty ? (
            <span className="shrink-0 text-caption font-medium text-caution">
              {pe.unsaved}
              {diff !== null && (diff.added > 0 || diff.removed > 0)
                ? ` (+${diff.added} −${diff.removed})`
                : ''}
            </span>
          ) : null}
        </div>

        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          {openScript !== null ? (
            <>
              {dirty ? (
                <Button
                  tone="quiet"
                  icon={<RotateCcw size={13} aria-hidden />}
                  onClick={handleDiscard}
                >
                  {pe.discard}
                </Button>
              ) : null}
              <Button
                tone={dirty ? 'prominent' : 'plain'}
                disabled={!dirty}
                busy={saveMutation.isPending}
                icon={<Save size={13} aria-hidden />}
                onClick={handleSave}
              >
                {m.common.save}
              </Button>
              {effectiveKind === 'strategy' ? (
                <Button
                  tone="plain"
                  disabled={activeChart === null}
                  busy={activeStrategyState?.running === true}
                  icon={<Play size={13} aria-hidden />}
                  onClick={() => {
                    setDrawerTab('report');
                    void handleRunStrategy();
                  }}
                >
                  {pe.reportButton}
                </Button>
              ) : null}
              <Button
                tone="plain"
                disabled={!addEligibility.ok}
                busy={addingToChart}
                title={addEligibility.ok ? undefined : addEligibility.error.message}
                aria-describedby={
                  !addEligibility.ok && effectiveKind === 'library'
                    ? 'pine-library-chart-note'
                    : undefined
                }
                icon={<Plus size={13} aria-hidden />}
                onClick={() => void handleAddToChart()}
              >
                {pe.addToChart}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {libraryNotice !== null ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={15} aria-hidden />}
          onDismiss={() => setLibraryNotice(null)}
        >
          {libraryNotice.message}
        </Banner>
      ) : null}

      {saveError !== null ? (
        <Banner
          tone="caution"
          icon={<TriangleAlert size={15} aria-hidden />}
          action={
            saveError.kind === 'conflict' ? (
              <Button tone="quiet" onClick={handleReloadSaved}>
                {pe.reloadSaved}
              </Button>
            ) : (
              <Button tone="quiet" onClick={handleSave}>
                {m.common.tryAgain}
              </Button>
            )
          }
          onDismiss={() => setSaveError(null)}
        >
          {saveError.message}
        </Banner>
      ) : null}

      {!addEligibility.ok && effectiveKind === 'library' && openScript !== null ? (
        <div
          id="pine-library-chart-note"
          className="border-b border-separator bg-chrome px-3 py-1.5 text-caption text-text-secondary"
        >
          {addEligibility.error.message}
        </div>
      ) : null}

      {chartNotice !== null ? (
        <Banner
          tone={chartNotice.kind === 'error' ? 'caution' : 'neutral'}
          icon={chartNotice.kind === 'error' ? <TriangleAlert size={15} aria-hidden /> : undefined}
          action={
            chartNotice.kind === 'added' ? (
              <TextLink to="/chart">{pe.openChart}</TextLink>
            ) : undefined
          }
          onDismiss={() => setChartNotice(null)}
        >
          {chartNotice.kind === 'added' ? chartNotice.message : chartNotice.error.message}
        </Banner>
      ) : null}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {showLibraryPanel ? (
          <div className="h-52 shrink-0 md:h-full md:w-60">
            <LibrarySidebar
              scripts={scripts}
              loading={listQuery.isPending}
              error={
                listQuery.isError
                  ? classifyLibraryError(listQuery.error, pe.errors.actions.load, m).message
                  : null
              }
              activeId={selectedId}
              drafts={drafts}
              onRetry={() => void listQuery.refetch()}
              onNew={() => {
                setDialogError(null);
                setNewDialogOpen(true);
              }}
              onOpen={(script) => {
                selectScript(script.id);
                if (layoutMode !== 'desktop') setLibraryOpen(false);
              }}
              onRename={(script) => {
                setDialogError(null);
                setRenamingScript(script);
              }}
              onDuplicate={(script) => duplicateMutation.mutate(script)}
              onDelete={(script) => setDeletingScript(script)}
            />
          </div>
        ) : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {selectedId === null ? (
            listQuery.isPending ? (
              <div className="flex flex-1 items-center justify-center">
                <LoadingIndicator size={28} label={pe.loadingScripts} />
              </div>
            ) : listQuery.isError ? (
              <EmptyState
                icon={<ServerCrash size={28} aria-hidden />}
                title={pe.loadScriptsFailedTitle}
                message={classifyLibraryError(listQuery.error, pe.errors.actions.load, m).message}
                action={
                  <Button tone="prominent" onClick={() => void listQuery.refetch()}>
                    {m.common.tryAgain}
                  </Button>
                }
              />
            ) : (
              <EmptyState
                icon={<Code2 size={28} aria-hidden />}
                title={pe.noScriptOpenTitle}
                message={pe.noScriptOpenMessage}
                action={
                  <Button
                    tone="prominent"
                    icon={<Plus size={14} aria-hidden />}
                    onClick={() => {
                      setDialogError(null);
                      setNewDialogOpen(true);
                    }}
                  >
                    {pe.newScript}
                  </Button>
                }
              />
            )
          ) : detailQuery.isPending && openScript === null ? (
            <div className="flex flex-1 items-center justify-center">
              <LoadingIndicator size={28} label={pe.loadingScript} />
            </div>
          ) : detailQuery.isError && openScript === null ? (
            <EmptyState
              icon={<ServerCrash size={28} aria-hidden />}
              title={pe.openScriptFailedTitle}
              message={classifyLibraryError(detailQuery.error, pe.errors.actions.open, m).message}
              action={
                <Button tone="prominent" onClick={() => void detailQuery.refetch()}>
                  {m.common.tryAgain}
                </Button>
              }
            />
          ) : openScript === null ? null : (
            <>
              <PineCodeEditor
                ref={editorRef}
                scriptId={openScript.id}
                value={displayedSource}
                catalog={catalog}
                theme={resolvedTheme}
                onChange={handleEdit}
                diagnose={diagnose}
                onCursorChange={setCursor}
                {...(seams?.lintDelayMs === undefined ? {} : { lintDelayMs: seams.lintDelayMs })}
              />

              {/* Bottom Drawer: Problems + Strategy Report (no equity curve, no logs tab) */}
              <section
                aria-label={pe.editorOutputAria}
                className="flex h-44 shrink-0 flex-col border-t border-separator bg-background md:h-60"
              >
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-separator bg-chrome px-2 py-1">
                  <div
                    className="flex items-center gap-1"
                    role="tablist"
                    aria-label={pe.drawerTabsAria}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={drawerTab === 'problems'}
                      onClick={() => setDrawerTab('problems')}
                      className={cx(
                        'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-caption font-medium coarse:min-h-11',
                        drawerTab === 'problems'
                          ? 'bg-selected text-text'
                          : 'text-text-secondary hover:bg-hover hover:text-text',
                      )}
                    >
                      <span>{pe.problemsTab}</span>
                      {problems.length > 0 ? (
                        <span
                          className={cx(
                            'rounded px-1 tabular-nums',
                            severityCounts.errors > 0 ? 'text-down' : 'text-caution',
                          )}
                        >
                          {problems.length}
                        </span>
                      ) : null}
                    </button>
                    {effectiveKind === 'strategy' ? (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={drawerTab === 'report'}
                        onClick={() => setDrawerTab('report')}
                        className={cx(
                          'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-caption font-medium coarse:min-h-11',
                          drawerTab === 'report'
                            ? 'bg-selected text-text'
                            : 'text-text-secondary hover:bg-hover hover:text-text',
                        )}
                      >
                        <span>{pe.reportTab}</span>
                        {activeStrategyState?.report !== null &&
                        activeStrategyState?.report !== undefined ? (
                          <span className="text-text-tertiary tabular-nums">
                            ({activeStrategyState.report.trades.length})
                          </span>
                        ) : null}
                      </button>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-3 pe-1 text-caption tabular-nums text-text-secondary">
                    {layoutState.phase === 'failed' ? (
                      <StatusMessage tone="error">{pe.layoutUnavailable}</StatusMessage>
                    ) : null}
                    <span data-testid="editor-cursor">
                      {pe.cursorPosition(cursor.line, cursor.column)}
                    </span>
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-hidden">
                  {drawerTab === 'problems' ? (
                    <ProblemsPanel problems={problems} onSelect={handleSelectProblem} />
                  ) : (
                    <StrategyReportPanel
                      isStrategy={effectiveKind === 'strategy'}
                      activeChart={activeChart}
                      running={activeStrategyState?.running === true}
                      report={activeStrategyState?.report ?? null}
                      barCount={activeStrategyState?.bars ?? 0}
                      error={activeStrategyState?.error ?? null}
                      onRun={() => void handleRunStrategy()}
                    />
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <NewScriptDialog
        open={newDialogOpen}
        busy={createMutation.isPending}
        serverError={dialogError}
        existing={scripts}
        onOpenChange={(open) => {
          setNewDialogOpen(open);
          if (!open) setDialogError(null);
        }}
        onCreate={(name, kind) => createMutation.mutate({ name, kind })}
      />

      <RenameScriptDialog
        script={renamingScript}
        busy={renameMutation.isPending}
        serverError={dialogError}
        existing={scripts}
        onOpenChange={(open) => {
          if (!open) {
            setRenamingScript(null);
            setDialogError(null);
          }
        }}
        onRename={(script, name) => renameMutation.mutate({ script, name })}
      />

      <DeleteScriptDialog
        script={deletingScript}
        busy={deleteMutation.isPending}
        onOpenChange={(open) => {
          if (!open) setDeletingScript(null);
        }}
        onConfirm={(script) => deleteMutation.mutate(script)}
      />
    </div>
  );
}

/** The Pine editor page, wrapped in `LayoutProvider` to read and update the active chart. */
export function PineEditorPage({ seams }: { readonly seams?: PineEditorSeams }) {
  const api = useApi();
  const settings = useQuery(settingsQuery(api));
  const values = settings.data?.settings ?? {};
  const defaultTimeframe = values.defaultTimeframe ?? SETTINGS_DEFAULTS.defaultTimeframe;
  const rawType = values.defaultChartType ?? SETTINGS_DEFAULTS.defaultChartType;
  const defaultChartType = isV1ChartType(rawType) ? rawType : 'candles';

  return (
    <LayoutProvider
      initialSeed={{
        market: DEFAULT_MARKET,
        timeframe: defaultTimeframe,
        chartType: defaultChartType,
        scaleMode: 'regular',
      }}
      {...(seams?.timer === undefined ? {} : { timer: seams.timer })}
    >
      <PineEditorWorkspace seams={seams} />
    </LayoutProvider>
  );
}

// Ported from DegenView src/ui/portfolio/import_preview.rs (the band of counts, the problem cards,
// the rows, the footer) and src/ui/portfolio/tab/import.rs (GPL-3.0-only).
// Import Transactions: a CSV in the app's own format is read by the server and previewed (what it
// would write, the errors that block it, the warnings that do not), then imported all or none.

import { zonedTimestamp } from '@md/core/format';
import type { PortfolioImportPreview } from '@md/protocol/portfolio';
import { API_ROUTES } from '@md/protocol/rest';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Dialog } from 'radix-ui';
import { useId, useState } from 'react';
import { useApi } from '../../app/services.tsx';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { StatusMessage } from '../../ui/StatusMessage.tsx';
import { useTimeZone } from '../settings/zone.ts';
import { failureMessage, PORTFOLIO_KEY } from './api.ts';

function Problems({
  title,
  problems,
  tone,
}: {
  readonly title: string;
  readonly problems: PortfolioImportPreview['errors'];
  readonly tone: 'error' | 'neutral';
}) {
  if (problems.length === 0) return null;
  return (
    <section className="flex flex-col gap-1 rounded-card border border-card-border bg-card p-3">
      <h3 className={tone === 'error' ? 'font-semibold text-down' : 'font-semibold text-caution'}>
        {title}
      </h3>
      <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto text-caption">
        {problems.map((problem) => (
          <li key={`${problem.line ?? 0}-${problem.message}`}>{problem.message}</li>
        ))}
      </ul>
    </section>
  );
}

function Preview({ preview }: { readonly preview: PortfolioImportPreview }) {
  const m = useMessages();
  const zone = useTimeZone();
  const { transactions, errors, warnings } = preview;
  const buys = transactions.filter((each) => each.type === 'buy').length;
  const sells = transactions.filter((each) => each.type === 'sell').length;
  const assets = new Set(
    transactions.map((each) => `${each.asset.market.source}:${each.asset.market.symbol}`),
  ).size;
  const rows = transactions.toSorted((a, b) => b.time - a.time).slice(0, 100);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-caption text-text-secondary">
        {m.portfolio.importDialog.summaryCounts(transactions.length, buys, sells, assets)}
      </p>
      <Problems
        title={m.portfolio.importDialog.errorsHeading(errors.length)}
        problems={errors}
        tone="error"
      />
      <Problems
        title={m.portfolio.importDialog.warningsHeading(warnings.length)}
        problems={warnings}
        tone="neutral"
      />
      {rows.length === 0 ? null : (
        <ul
          aria-label={m.portfolio.importDialog.listAria}
          className="flex max-h-56 flex-col overflow-y-auto"
        >
          {rows.map((row, index) => (
            <li
              key={`${row.time}-${index}`}
              className="flex items-center gap-2 border-b border-separator py-1.5 text-caption last:border-b-0"
            >
              <span className="w-24 shrink-0 text-text-secondary">
                {zonedTimestamp(row.time, zone).slice(0, 10)}
              </span>
              <span className="min-w-0 flex-1 truncate">{row.asset.symbol}</span>
              <span className="text-text-secondary">{m.portfolio.transactionTypes[row.type]}</span>
              <span className="tabular-nums">{row.quantity}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The Import Transactions sheet. */
export function ImportDialog({
  open,
  onOpenChange,
  onImported,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onImported: (count: number) => void;
}) {
  const m = useMessages();
  const api = useApi();
  const queryClient = useQueryClient();
  const inputId = useId();
  const [csv, setCsv] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const preview = useMutation({
    mutationFn: (text: string) =>
      api.call(API_ROUTES.portfolio.previewImport, { body: { csv: text } }),
  });
  const commit = useMutation({
    mutationFn: (text: string) => api.call(API_ROUTES.portfolio.importCsv, { body: { csv: text } }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: PORTFOLIO_KEY });
      onOpenChange(false);
      onImported(result.imported);
    },
  });
  const read = async (file: File) => {
    const text = await file.text();
    setFileName(file.name);
    commit.reset();
    if (text.trim() === '') {
      setCsv(null);
      preview.reset();
      return;
    }
    setCsv(text);
    preview.mutate(text);
  };
  const shown = preview.data;
  const blocked = shown === undefined || shown.errors.length > 0 || shown.transactions.length === 0;
  let footer = m.portfolio.importDialog.footerDefault;
  if (fileName !== null && csv === null) footer = m.portfolio.importDialog.footerEmpty;
  if (shown !== undefined) {
    footer =
      shown.errors.length > 0
        ? m.portfolio.importDialog.footerErrors(shown.errors.length)
        : shown.transactions.length === 0
          ? m.portfolio.importDialog.footerNothingNew
          : shown.warnings.length > 0
            ? m.portfolio.importDialog.footerReadyWarnings(shown.warnings.length)
            : m.portfolio.importDialog.footerReady;
  }
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/40" />
        <Dialog.Content className="fixed top-1/2 inset-x-0 mx-auto z-50 flex max-h-[92dvh] w-[min(600px,calc(100vw-24px))] -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-card bg-surface p-5 shadow-float">
          <div className="flex flex-col gap-1">
            <Dialog.Title className="text-body font-semibold">
              {m.portfolio.importDialog.title}
            </Dialog.Title>
            <Dialog.Description className="text-caption text-text-secondary">
              {m.portfolio.importDialog.description}
            </Dialog.Description>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor={inputId}
              className="inline-flex h-7 cursor-pointer items-center rounded-md border border-card-border bg-control px-3 font-medium hover:bg-card-hover coarse:min-h-11"
            >
              {m.portfolio.importDialog.chooseFile}
            </label>
            <input
              id={inputId}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              aria-label={m.portfolio.importDialog.csvFileAria}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file !== undefined) void read(file);
              }}
            />
            {fileName === null ? null : (
              <span className="min-w-0 truncate text-caption text-text-secondary">{fileName}</span>
            )}
          </div>
          {preview.isPending ? (
            <StatusMessage>{m.portfolio.importDialog.readingFile}</StatusMessage>
          ) : null}
          {preview.isError ? (
            <StatusMessage tone="error">{failureMessage(preview.error, m)}</StatusMessage>
          ) : null}
          {shown === undefined ? null : <Preview preview={shown} />}
          {commit.isError ? (
            <StatusMessage tone="error">{failureMessage(commit.error, m)}</StatusMessage>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="me-auto text-caption text-text-secondary">{footer}</span>
            <Dialog.Close asChild>
              <Button>{m.common.cancel}</Button>
            </Dialog.Close>
            <Button
              tone="prominent"
              busy={commit.isPending}
              disabled={blocked || csv === null}
              onClick={() => {
                if (csv !== null) commit.mutate(csv);
              }}
            >
              {shown === undefined || shown.transactions.length === 0
                ? m.portfolio.importDialog.importButton
                : m.portfolio.importDialog.importCountButton(shown.transactions.length)}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

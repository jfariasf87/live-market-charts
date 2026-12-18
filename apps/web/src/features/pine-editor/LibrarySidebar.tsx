// Script library sidebar: lists saved scripts by name and kind, marks unsaved drafts, filters by
// search text, and exposes New, Open, Rename, Duplicate, and Delete actions.
import type { EntityId } from '@md/protocol/base';
import type { ScriptSummary } from '@md/protocol/pine';
import {
  Code2,
  Copy,
  EllipsisVertical,
  FileCode2,
  Pencil,
  Plus,
  Search,
  ServerCrash,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { Button } from '../../ui/Button.tsx';
import { cx } from '../../ui/cx.ts';
import { EmptyState } from '../../ui/EmptyState.tsx';
import { LoadingIndicator } from '../../ui/LoadingIndicator.tsx';
import { Menu, MenuItem, MenuSeparator } from '../../ui/Menu.tsx';
import { sortScriptsByName } from './api.ts';
import type { DraftMap } from './drafts.ts';
import { scriptKindLabel } from './templates.ts';

export interface LibrarySidebarProps {
  readonly scripts: readonly ScriptSummary[];
  readonly loading: boolean;
  readonly error: string | null;
  readonly activeId: EntityId | null;
  readonly drafts: DraftMap;
  readonly onRetry: () => void;
  readonly onNew: () => void;
  readonly onOpen: (script: ScriptSummary) => void;
  readonly onRename: (script: ScriptSummary) => void;
  readonly onDuplicate: (script: ScriptSummary) => void;
  readonly onDelete: (script: ScriptSummary) => void;
}

export function LibrarySidebar({
  scripts,
  loading,
  error,
  activeId,
  drafts,
  onRetry,
  onNew,
  onOpen,
  onRename,
  onDuplicate,
  onDelete,
}: LibrarySidebarProps) {
  const m = useMessages();
  const s = m.pineEditor.sidebar;
  const [query, setQuery] = useState('');

  const sorted = useMemo(() => sortScriptsByName(scripts), [scripts]);
  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed === '') return sorted;
    return sorted.filter(
      (script) =>
        script.name.toLowerCase().includes(trimmed) ||
        scriptKindLabel(script.kind, m).toLowerCase().includes(trimmed),
    );
  }, [sorted, query, m]);

  return (
    <aside
      aria-label={s.ariaLabel}
      className="flex h-full min-h-0 flex-col border-e border-separator bg-background"
    >
      <div className="flex items-center justify-between gap-2 border-b border-separator px-3 py-2">
        <span className="text-body font-semibold text-text">{m.pineEditor.scriptsHeading}</span>
        <Button
          tone="plain"
          icon={<Plus size={14} aria-hidden />}
          onClick={onNew}
          aria-label={m.pineEditor.newScript}
        >
          {m.pineEditor.newButton}
        </Button>
      </div>

      {!loading && error === null && scripts.length > 0 ? (
        <div className="border-b border-separator px-2.5 py-2">
          <div className="flex h-7 items-center gap-1.5 rounded-md border border-card-border bg-surface px-2 focus-within:border-selected-stroke coarse:h-11">
            <Search size={13} className="shrink-0 text-text-tertiary" aria-hidden />
            <input
              type="search"
              aria-label={s.filterAria}
              placeholder={s.filterPlaceholder}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-tertiary"
            />
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {loading ? (
          <div className="flex h-36 items-center justify-center">
            <LoadingIndicator size={24} label={s.loading} />
          </div>
        ) : error !== null ? (
          <EmptyState
            icon={<ServerCrash size={24} aria-hidden />}
            title={m.pineEditor.loadScriptsFailedTitle}
            message={error}
            action={
              <Button tone="prominent" onClick={onRetry}>
                {m.common.tryAgain}
              </Button>
            }
          />
        ) : scripts.length === 0 ? (
          <EmptyState
            icon={<Code2 size={24} aria-hidden />}
            title={s.emptyTitle}
            message={s.emptyMessage}
            action={
              <Button tone="prominent" icon={<Plus size={14} aria-hidden />} onClick={onNew}>
                {m.pineEditor.newScript}
              </Button>
            }
          />
        ) : filtered.length === 0 ? (
          <div className="px-3 py-6 text-center text-caption text-text-secondary">
            {s.noMatch(query.trim())}
          </div>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {filtered.map((script) => {
              const selected = script.id === activeId;
              const hasDraft = script.id in drafts;
              return (
                <li
                  key={script.id}
                  className={cx(
                    'flex items-center gap-1 rounded-md',
                    selected ? 'bg-selected text-text' : 'text-text hover:bg-hover',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onOpen(script)}
                    aria-current={selected ? 'true' : undefined}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start coarse:min-h-11"
                  >
                    <FileCode2 size={14} className="shrink-0 text-text-secondary" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-body font-medium" title={script.name}>
                          {script.name}
                        </span>
                        {hasDraft ? (
                          <span
                            title={s.unsavedChanges}
                            className="size-1.5 shrink-0 rounded-full bg-caution"
                          >
                            <span className="sr-only">{s.unsavedChanges}</span>
                          </span>
                        ) : null}
                      </div>
                      <div className="text-caption text-text-secondary">
                        {scriptKindLabel(script.kind, m)}
                      </div>
                    </div>
                  </button>
                  <Menu
                    align="end"
                    trigger={
                      <button
                        type="button"
                        aria-label={s.actionsFor(script.name)}
                        className="flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text coarse:size-11"
                      >
                        <EllipsisVertical size={14} aria-hidden />
                      </button>
                    }
                  >
                    <MenuItem
                      icon={<Pencil size={13} aria-hidden />}
                      onSelect={() => onRename(script)}
                    >
                      {s.rename}
                    </MenuItem>
                    <MenuItem
                      icon={<Copy size={13} aria-hidden />}
                      onSelect={() => onDuplicate(script)}
                    >
                      {s.duplicate}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem
                      icon={<Trash2 size={13} aria-hidden />}
                      destructive
                      onSelect={() => onDelete(script)}
                    >
                      {m.common.delete}
                    </MenuItem>
                  </Menu>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}

// Problems list panel for the Pine editor drawer: shows compile diagnostics and runtime errors
// from strategy runs, and jumps the editor cursor to the chosen problem.
import type { Diagnostic } from '@md/protocol/pine';
import { CircleAlert, CircleCheck, TriangleAlert } from 'lucide-react';
import { useMessages } from '../../i18n/index.ts';
import { diagnosticKey, formatDiagnosticLocation } from './problems.ts';

export interface ProblemsPanelProps {
  readonly problems: readonly Diagnostic[];
  readonly onSelect: (diagnostic: Diagnostic) => void;
}

export function ProblemsPanel({ problems, onSelect }: ProblemsPanelProps) {
  const m = useMessages();
  if (problems.length === 0) {
    return (
      <div className="flex h-full min-h-24 items-center justify-center gap-2 px-4 py-6 text-text-secondary">
        <CircleCheck size={16} aria-hidden />
        <span>{m.pineEditor.problems.empty}</span>
      </div>
    );
  }

  return (
    <ul
      aria-label={m.pineEditor.problems.listAria}
      className="divide-y divide-separator overflow-y-auto"
    >
      {problems.map((diagnostic, index) => {
        const location = formatDiagnosticLocation(diagnostic, m);
        const isError = diagnostic.severity === 'error';
        return (
          <li key={`${diagnosticKey(diagnostic)}-${index}`}>
            <button
              type="button"
              onClick={() => onSelect(diagnostic)}
              className="flex min-h-9 w-full items-start gap-2.5 px-3 py-2 text-start hover:bg-hover coarse:min-h-11"
            >
              <span
                className={isError ? 'mt-0.5 shrink-0 text-down' : 'mt-0.5 shrink-0 text-caution'}
                aria-hidden
              >
                {isError ? <CircleAlert size={14} /> : <TriangleAlert size={14} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-body text-text">{diagnostic.message}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-2 text-caption text-text-secondary">
                  <span>{diagnostic.code}</span>
                  {location === '' ? null : <span>{location}</span>}
                  <span>{diagnostic.category}</span>
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

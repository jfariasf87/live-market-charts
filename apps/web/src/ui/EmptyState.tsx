// Ported from DegenView src/ui/kit/page.rs (`empty_state`) (GPL-3.0-only).
// What a page shows with nothing in it: a bare icon, a title, a line of what to do, and the action
// that does it.
import type { ReactNode } from 'react';

export interface EmptyStateProps {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly message?: ReactNode;
  readonly action?: ReactNode;
}

/** An empty page's centre. */
export function EmptyState({ icon, title, message, action }: EmptyStateProps) {
  return (
    <div className="flex h-full min-h-48 flex-col items-center justify-center gap-3 p-6 text-center">
      {icon === undefined ? null : <div className="text-text-secondary">{icon}</div>}
      <div className="flex max-w-sm flex-col gap-1">
        <h2 className="text-body font-semibold">{title}</h2>
        {message === undefined ? null : <p className="text-text-secondary">{message}</p>}
      </div>
      {action}
    </div>
  );
}

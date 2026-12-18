// Ported from DegenView src/ui/kit/card.rs (`card_frame`) and src/ui/settings/window.rs
// (`section`) (GPL-3.0-only).
// A flat card: a faint fill and a visible hairline, radius 10, no shadow. A section is a titled
// group of them.
import type { HTMLAttributes, ReactNode } from 'react';
import { cx } from './cx.ts';

/** A card. */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={cx('rounded-card border border-card-border bg-card', className)} />
  );
}

export interface SectionProps {
  readonly title: string;
  /** One line under the title. */
  readonly description?: ReactNode;
  readonly children: ReactNode;
}

/** A titled group of cards. */
export function Section({ title, description, children }: SectionProps) {
  return (
    <section className="flex flex-col gap-2">
      <header className="flex flex-col gap-0.5 px-1">
        <h2 className="text-body font-semibold">{title}</h2>
        {description === undefined ? null : (
          <p className="text-caption text-text-secondary">{description}</p>
        )}
      </header>
      {children}
    </section>
  );
}

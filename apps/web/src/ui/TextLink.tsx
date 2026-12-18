// Links are gray (ui-style.md, Links are gray): the secondary text colour, underlined, never blue.
import type { AnchorHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router';
import { cx } from './cx.ts';

const LINK = 'text-text-secondary underline underline-offset-2 hover:text-text';

/** A link inside the app. */
export function TextLink({ className, ...rest }: LinkProps) {
  return <Link {...rest} className={cx(LINK, className)} />;
}

/** A link out of the app: it opens in a new tab and tells it nothing about this one. */
export function ExternalLink({ className, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...rest} target="_blank" rel="noreferrer noopener" className={cx(LINK, className)} />;
}

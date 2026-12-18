// Ported from DegenView src/ui/kit/menu/*.rs (`menu_row`, `menu_heading`, `menu_separator`,
// `fitted_menu`) (GPL-3.0-only).
// A pull-down menu exactly as wide as its longest row: the panel sizes to its rows (max-content),
// never a guessed width. It floats, so it has a shadow. Rows are
// 28 px, 44 px on a touch screen.
import { DropdownMenu } from 'radix-ui';
import type { ReactNode } from 'react';
import { cx } from './cx.ts';

export interface MenuProps {
  /** The control that opens it: a button, which gets the menu's state. */
  readonly trigger: ReactNode;
  readonly children: ReactNode;
  readonly align?: 'start' | 'center' | 'end';
  readonly side?: 'top' | 'right' | 'bottom' | 'left';
}

/** The class of a menu's floating panel: as wide as its longest row. */
export const MENU_PANEL =
  'z-50 w-max min-w-0 max-w-[calc(100vw-16px)] rounded-lg bg-surface p-1 shadow-float';

/** A pull-down menu. */
export function Menu({ trigger, children, align = 'start', side = 'bottom' }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align={align}
          side={side}
          sideOffset={4}
          collisionPadding={8}
          className={MENU_PANEL}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

export interface MenuItemProps {
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly onSelect: () => void;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
}

/** A row that does something. */
export function MenuItem({
  icon,
  children,
  onSelect,
  destructive = false,
  disabled = false,
}: MenuItemProps) {
  return (
    <DropdownMenu.Item
      onSelect={onSelect}
      disabled={disabled}
      className={cx(
        'flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md px-2 outline-none coarse:h-11',
        'data-[highlighted]:bg-selected data-[disabled]:opacity-50',
        destructive ? 'text-down' : 'text-text',
      )}
    >
      {icon === undefined ? null : <span className="text-text-secondary">{icon}</span>}
      {children}
    </DropdownMenu.Item>
  );
}

/** A heading over a group of rows. */
export function MenuHeading({ children }: { readonly children: ReactNode }) {
  return (
    <DropdownMenu.Label className="whitespace-nowrap px-2 pt-1.5 pb-1 text-caption text-text-secondary">
      {children}
    </DropdownMenu.Label>
  );
}

/** A hairline between groups of rows. */
export function MenuSeparator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-separator" />;
}

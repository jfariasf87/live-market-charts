// Ported from DegenView src/ui/icons.rs (`Icon::PriceScale`) and src/ui/kit/menu/*.rs
// (`menu_row` with its check and shortcut slots) (GPL-3.0-only).
// The chart page's own controls: the flat toolbar button, the hairline between its groups, a menu
// row that is one of a set of choices (checked when it is the one, a shortcut or a note on its
// right), and the price-scale glyph.
import { Check } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { Children, type ComponentProps, type ReactNode } from 'react';
import { useToolPlacement } from '../../mobile/placement.ts';
import { cx } from '../../ui/cx.ts';

/**
 * A button of the chart's toolbar: bare, a faint tint on hover, lit while its menu is open, 44 px
 * square on a touch screen. In the toolbar's More menu it is a row: its glyph and its name (its
 * label), and a plain action puts the menu away; one that opens its own menu or dialog keeps it.
 */
export function ToolbarButton({ className, children, onClick, ...rest }: ComponentProps<'button'>) {
  const { placement, close } = useToolPlacement();
  if (placement === 'menu') {
    const [glyph] = Children.toArray(children);
    return (
      <button
        type="button"
        {...rest}
        onClick={(event) => {
          onClick?.(event);
          if (!event.currentTarget.hasAttribute('aria-haspopup')) close();
        }}
        className={cx(
          'flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-start whitespace-nowrap text-text select-none coarse:h-11',
          'hover:bg-hover data-[state=open]:bg-selected disabled:text-text-tertiary disabled:hover:bg-transparent',
          className,
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-text-secondary">
          {glyph}
        </span>
        <span className="truncate">{rest['aria-label'] ?? rest.title}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      {...rest}
      onClick={onClick}
      className={cx(
        'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-text select-none coarse:min-h-11 coarse:min-w-11',
        'hover:bg-hover data-[state=open]:bg-selected disabled:text-text-tertiary disabled:hover:bg-transparent',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** The hairline between two groups of the toolbar. */
export function ToolbarSeparator() {
  return <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-separator" />;
}

/** A set of rows of which one is chosen. */
export function Choices<Value extends string>({
  value,
  onChange,
  options,
  children,
}: {
  readonly value: Value;
  readonly onChange: (value: Value) => void;
  /** Every value a row may hold, so a pick is known to be one. */
  readonly options: readonly Value[];
  readonly children: ReactNode;
}) {
  return (
    <DropdownMenu.RadioGroup
      value={value}
      onValueChange={(next: string) => {
        const chosen = options.find((option) => option === next);
        if (chosen !== undefined) onChange(chosen);
      }}
    >
      {children}
    </DropdownMenu.RadioGroup>
  );
}

/** A row with a check while it is on. Picking it leaves the menu open, as a switch. */
export function CheckChoice({
  checked,
  label,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <DropdownMenu.CheckboxItem
      checked={checked}
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(next) => onChange(next === true)}
      className="flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md pe-2 ps-1.5 text-text outline-none data-[highlighted]:bg-selected coarse:h-11"
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <DropdownMenu.ItemIndicator>
          <Check size={14} aria-hidden />
        </DropdownMenu.ItemIndicator>
      </span>
      <span className="flex-1">{label}</span>
    </DropdownMenu.CheckboxItem>
  );
}

/** One row of `Choices`: a check while it is the one, its label, and a shortcut or a note. */
export function Choice({
  value,
  label,
  detail,
  disabled = false,
  title,
}: {
  readonly value: string;
  readonly label: string;
  readonly detail?: string | null;
  readonly disabled?: boolean;
  readonly title?: string;
}) {
  return (
    <DropdownMenu.RadioItem
      value={value}
      disabled={disabled}
      title={title}
      className={cx(
        'flex h-7 cursor-default select-none items-center gap-2 whitespace-nowrap rounded-md pe-2 ps-1.5 text-text outline-none coarse:h-11',
        'data-[highlighted]:bg-selected data-[disabled]:text-text-tertiary',
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        <DropdownMenu.ItemIndicator>
          <Check size={14} aria-hidden />
        </DropdownMenu.ItemIndicator>
      </span>
      <span className="flex-1">{label}</span>
      {detail === undefined || detail === null ? null : (
        <span className="ps-6 text-caption text-text-tertiary">{detail}</span>
      )}
    </DropdownMenu.RadioItem>
  );
}

/** The price-scale glyph: an axis with three ticks (`Icon::PriceScale`), in the text colour. */
export function PriceScaleIcon({ size }: { readonly size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      aria-hidden
    >
      <path d="M12 2V14M12 3.6H6.4M12 8H3.6M12 12.4H7.6" />
    </svg>
  );
}

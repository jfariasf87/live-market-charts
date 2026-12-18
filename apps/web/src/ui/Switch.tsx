// Ported from DegenView src/ui/kit/form.rs (`switch`, `paint_switch`) (GPL-3.0-only).
// A switch: an inset well when off, the text colour's plate when on, never blue. It saves as it is
// switched, as every setting does. Its label fills the row, so a tap anywhere on
// the row switches it: the plate alone is smaller than a finger.
import { Switch as RadixSwitch } from 'radix-ui';
import { useId } from 'react';

export interface SwitchProps {
  readonly label: string;
  /** A line under the label of what the switch does, read with it by assistive technology. */
  readonly description?: string | undefined;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
}

/** A labelled switch. */
export function Switch({ label, description, checked, onChange, disabled = false }: SwitchProps) {
  const id = useId();
  const named = `${id}-label`;
  const described = `${id}-description`;
  return (
    <div className="flex min-h-7 items-center justify-between gap-3 coarse:min-h-11">
      <label htmlFor={id} className="flex min-w-0 flex-1 flex-col justify-center self-stretch">
        <span id={named} className="text-body">
          {label}
        </span>
        {description === undefined ? null : (
          <span id={described} className="text-caption text-text-secondary">
            {description}
          </span>
        )}
      </label>
      <RadixSwitch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-labelledby={named}
        aria-describedby={description === undefined ? undefined : described}
        className="relative h-5 w-8 shrink-0 rounded-full bg-well transition-colors disabled:opacity-50 data-[state=checked]:bg-text coarse:before:absolute coarse:before:-inset-3 coarse:before:content-['']"
      >
        <RadixSwitch.Thumb className="absolute start-0.5 top-0.5 size-4 rounded-full bg-surface shadow-[0_0_0_1px_var(--md-card-border)] transition-[inset-inline-start] data-[state=checked]:start-3.5" />
      </RadixSwitch.Root>
    </div>
  );
}

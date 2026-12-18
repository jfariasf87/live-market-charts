// Ported from DegenView src/ui/kit/form.rs (`segmented`) (GPL-3.0-only).
// A row of choices with one chosen: the chosen one on a raised plate, the rest bare. It saves as it
// is chosen.
import { ToggleGroup } from 'radix-ui';

export interface SegmentedProps<Value extends string> {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { readonly value: Value; readonly label: string }[];
  readonly onChange: (value: Value) => void;
}

/** A segmented control. */
export function Segmented<Value extends string>({
  label,
  value,
  options,
  onChange,
}: SegmentedProps<Value>) {
  return (
    <ToggleGroup.Root
      type="single"
      aria-label={label}
      value={value}
      onValueChange={(next: string) => {
        const chosen = options.find((option) => option.value === next);
        if (chosen !== undefined) onChange(chosen.value);
      }}
      className="inline-flex h-7 items-center gap-0.5 rounded-md bg-well p-0.5 coarse:h-11"
    >
      {options.map((option) => (
        <ToggleGroup.Item
          key={option.value}
          value={option.value}
          className="h-full rounded-[5px] px-3 text-text-secondary data-[state=on]:bg-control data-[state=on]:text-text data-[state=on]:shadow-[0_0_0_1px_var(--md-card-border)]"
        >
          {option.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

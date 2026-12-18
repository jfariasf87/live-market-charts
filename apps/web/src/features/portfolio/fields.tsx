// The portfolio sheets' own fields, in the kit's look: a labelled pull-down of fixed choices and a
// labelled date and time, each saying under it why a value cannot be used.
import { type SelectHTMLAttributes, useId } from 'react';
import { cx } from '../../ui/cx.ts';
import { StatusMessage } from '../../ui/StatusMessage.tsx';

const BOX = 'h-8 rounded-md border border-card-border bg-surface px-2 text-text coarse:h-11';

export interface SelectFieldProps<Value extends string>
  extends Omit<SelectHTMLAttributes<HTMLSelectElement>, 'id' | 'value' | 'onChange'> {
  readonly label: string;
  readonly value: Value;
  readonly options: readonly { readonly value: Value; readonly label: string }[];
  readonly onChange: (value: Value) => void;
}

/** A labelled choice among `options`. */
export function SelectField<Value extends string>({
  label,
  value,
  options,
  onChange,
  className,
  ...rest
}: SelectFieldProps<Value>) {
  const id = useId();
  return (
    <div className={cx('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-body text-text-secondary">
        {label}
      </label>
      <select
        {...rest}
        id={id}
        value={value}
        onChange={(event) => {
          const chosen = options.find((option) => option.value === event.target.value);
          if (chosen !== undefined) onChange(chosen.value);
        }}
        className={BOX}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}

export interface DateTimeFieldProps {
  readonly label: string;
  /** As a `datetime-local` input holds it: `2024-03-05T14:30`, in local time. */
  readonly value: string;
  readonly error?: string | null;
  readonly onChange: (value: string) => void;
}

/** A labelled local date and time. */
export function DateTimeField({ label, value, error, onChange }: DateTimeFieldProps) {
  const id = useId();
  const failing = error !== undefined && error !== null && error !== '';
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-body text-text-secondary">
        {label}
      </label>
      <input
        id={id}
        type="datetime-local"
        value={value}
        aria-invalid={failing || undefined}
        onChange={(event) => onChange(event.target.value)}
        className={cx(BOX, failing ? 'border-down' : '')}
      />
      {failing ? <StatusMessage tone="error">{error}</StatusMessage> : null}
    </div>
  );
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `epochMs` as a `datetime-local` input holds it, in the browser's time. */
export function localDateTime(epochMs: number): string {
  const date = new Date(epochMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** What a `datetime-local` input holds, as epoch milliseconds; `undefined` when it holds none. */
export function epochOfLocal(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return undefined;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : undefined;
}

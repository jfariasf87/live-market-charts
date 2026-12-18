// Ported from DegenView src/pine_studio/inputs.rs (`cards`, `card`, `control`, `number_field`,
// `time_field`) (GPL-3.0-only).
// The Inputs tab: one row per `input.*()`, sectioned by group in the order each group first
// appears. A switch, a number field with its stepper (↑/↓ a step, ⇧ ten, ⌥ a tenth; typed values
// are clamped to the limits when the field is left, and a value it cannot take rings it red), a
// menu for options, sources and timeframes, a colour well, a text field (a session that Pine
// cannot read shows in red), a text area, and a time, which with a price can also be picked on the
// chart (ours). An input whose `active` condition does not hold is greyed out and keeps its value.
import type { StoredInput } from '@md/protocol/base';
import type { InputDefinition, InputValues } from '@md/protocol/pine';
import { Crosshair, Minus, Plus } from 'lucide-react';
import { Switch as RadixSwitch } from 'radix-ui';
import { type KeyboardEvent, type MouseEvent, useId, useState } from 'react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { placeable } from './confirm.ts';
import {
  floatBounds,
  formatTime,
  groups,
  type InputEdit,
  intBounds,
  menuIsCapped,
  type NumberKind,
  optionTitles,
  packedColor,
  parseTime,
  SOURCES,
  sessionIsValid,
  sourceTitle,
  strideOf,
  timeframeChoices,
  valueText,
  wellColor,
} from './inputs.ts';

export interface InputsPageProps {
  readonly inputs: readonly InputDefinition[];
  readonly values: InputValues;
  /** Which inputs can be changed, by id; an absent one can. */
  readonly active: Readonly<Record<string, boolean>>;
  readonly onEdit: (edit: InputEdit) => void;
  /** Picks a time or a price input on the chart; absent, none offers it. */
  readonly onPick?: (inputId: string) => void;
}

const FIELD =
  'h-7 rounded-md border border-card-border bg-well px-2 text-text outline-none focus:border-selected-stroke disabled:opacity-50 coarse:h-11';

/** A number typed in a field, with the stepper beside it. */
function NumberField({
  id,
  label,
  kind,
  value,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly kind: NumberKind;
  readonly value: number;
  readonly disabled: boolean;
  readonly onChange: (next: number) => void;
}) {
  const m = useMessages();
  // The text being typed, kept while the field has the keyboard.
  const [buffer, setBuffer] = useState<string | null>(null);
  const text = buffer ?? kind.format(value);
  const parsed = kind.parse(text);
  const invalid = buffer !== null && (parsed === null || !kind.contains(parsed));
  const change = (next: number) => {
    if (next !== value) onChange(next);
  };
  const commit = () => {
    if (buffer !== null && parsed !== null) change(kind.clamp(parsed));
    setBuffer(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    } else if (event.key === 'Escape' && buffer !== null) {
      // Escape drops the edit, and the dialog stays.
      event.preventDefault();
      event.stopPropagation();
      setBuffer(null);
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const next = kind.nudge(
        parsed ?? value,
        event.key === 'ArrowUp' ? 'up' : 'down',
        strideOf(event),
      );
      setBuffer(kind.format(next));
      change(next);
    }
  };
  const step = (direction: 'up' | 'down') => (event: MouseEvent) =>
    change(kind.nudge(value, direction, strideOf(event)));
  const hint = kind.hint();
  return (
    <span className="flex items-center gap-1.5">
      <input
        id={id}
        inputMode="decimal"
        value={text}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        // Escape takes back what was typed here before it closes anything.
        data-editing={buffer !== null && buffer !== kind.format(value) ? '' : undefined}
        title={hint ?? undefined}
        onFocus={() => setBuffer(kind.format(value))}
        onChange={(event) => setBuffer(event.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        className={cx(FIELD, 'w-[76px] text-end', invalid && 'border-down')}
      />
      <span className="flex">
        <button
          type="button"
          aria-label={m.pineSettings.inputs.decrease(label)}
          disabled={disabled}
          onClick={step('down')}
          className="flex size-6 items-center justify-center rounded-s-md border border-card-border bg-control text-text-secondary hover:text-text disabled:opacity-50 coarse:size-11"
        >
          <Minus size={12} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={m.pineSettings.inputs.increase(label)}
          disabled={disabled}
          onClick={step('up')}
          className="-ms-px flex size-6 items-center justify-center rounded-e-md border border-card-border bg-control text-text-secondary hover:text-text disabled:opacity-50 coarse:size-11"
        >
          <Plus size={12} aria-hidden />
        </button>
      </span>
    </span>
  );
}

/** A menu of stored values, the current one shown even when the choices no longer list it. */
function Choices({
  id,
  value,
  choices,
  disabled,
  capped,
  onChange,
}: {
  readonly id: string;
  readonly value: string;
  readonly choices: readonly { readonly value: string; readonly title: string }[];
  readonly disabled: boolean;
  readonly capped?: boolean;
  readonly onChange: (next: string) => void;
}) {
  const listed = choices.some((choice) => choice.value === value);
  return (
    <select
      id={id}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={cx(FIELD, capped === true ? 'max-w-[150px]' : 'max-w-[220px]')}
    >
      {choices.map((choice) => (
        <option key={choice.value} value={choice.value}>
          {choice.title}
        </option>
      ))}
      {listed ? null : <option value={value}>{value}</option>}
    </select>
  );
}

/**
 * A time, typed as `YYYY-MM-DD HH:MM`; a text that is no time changes nothing. The epoch itself (0)
 * shows empty: it is how a script says a time is not set yet (a range's end, an anchor), never a
 * chart's bar.
 */
function TimeField({
  id,
  value,
  disabled,
  onChange,
}: {
  readonly id: string;
  readonly value: number;
  readonly disabled: boolean;
  readonly onChange: (next: number) => void;
}) {
  const m = useMessages();
  const [buffer, setBuffer] = useState<string | null>(null);
  return (
    <input
      id={id}
      value={buffer ?? (value === 0 ? '' : formatTime(value))}
      placeholder={m.pineSettings.inputs.timePlaceholder}
      disabled={disabled}
      onChange={(event) => {
        setBuffer(event.target.value);
        const parsed = parseTime(event.target.value);
        if (parsed !== null && parsed !== value) onChange(parsed);
      }}
      onBlur={() => setBuffer(null)}
      className={cx(FIELD, 'w-[150px]')}
    />
  );
}

/** What edits one input, for its current value. */
function Control({
  id,
  input,
  label,
  current,
  disabled,
  set,
}: {
  readonly id: string;
  readonly input: InputDefinition;
  readonly label: string;
  readonly current: StoredInput;
  readonly disabled: boolean;
  readonly set: (value: StoredInput) => void;
}) {
  const m = useMessages();
  if (input.options !== null && current.kind !== 'bool' && current.kind !== 'color') {
    const titles = optionTitles(input);
    return (
      <Choices
        id={id}
        value={valueText(current)}
        disabled={disabled}
        capped={menuIsCapped(titles.map((each) => each.title))}
        choices={titles.map((each) => ({ value: valueText(each.value), title: each.title }))}
        onChange={(text) => {
          const picked = titles.find((each) => valueText(each.value) === text);
          if (picked !== undefined) set(picked.value);
        }}
      />
    );
  }
  switch (current.kind) {
    case 'bool':
      return (
        <RadixSwitch.Root
          id={id}
          checked={current.value}
          disabled={disabled}
          onCheckedChange={(on) => set({ kind: 'bool', value: on })}
          className="relative h-5 w-8 shrink-0 rounded-full bg-well transition-colors disabled:opacity-50 data-[state=checked]:bg-text coarse:before:absolute coarse:before:-inset-3 coarse:before:content-['']"
        >
          <RadixSwitch.Thumb className="absolute start-0.5 top-0.5 size-4 rounded-full bg-surface shadow-[0_0_0_1px_var(--md-card-border)] transition-[inset-inline-start] data-[state=checked]:start-3.5" />
        </RadixSwitch.Root>
      );
    case 'int':
      if (input.kind === 'time') {
        return (
          <TimeField
            id={id}
            value={current.value}
            disabled={disabled}
            onChange={(ms) => set({ kind: 'int', value: ms })}
          />
        );
      }
      return (
        <NumberField
          id={id}
          label={label}
          kind={input.kind === 'float' ? floatBounds(input, m) : intBounds(input, m)}
          value={current.value}
          disabled={disabled}
          onChange={(next) =>
            set(
              input.kind === 'float'
                ? { kind: 'float', value: next }
                : { kind: 'int', value: Math.trunc(next) },
            )
          }
        />
      );
    case 'float':
      return (
        <NumberField
          id={id}
          label={label}
          kind={floatBounds(input, m)}
          value={current.value}
          disabled={disabled}
          onChange={(next) => set({ kind: 'float', value: next })}
        />
      );
    case 'color':
      return (
        <input
          id={id}
          type="color"
          value={wellColor(current.value)}
          disabled={disabled}
          onChange={(event) =>
            set({ kind: 'color', value: packedColor(event.target.value, current.value & 0xff) })
          }
          className="h-7 w-11 cursor-pointer rounded-md border border-card-border bg-well p-0.5 disabled:opacity-50 coarse:h-11"
        />
      );
    case 'source':
      return (
        <Choices
          id={id}
          value={current.value}
          disabled={disabled}
          choices={SOURCES.map((name) => ({ value: name, title: sourceTitle(name, m) }))}
          onChange={(name) => set({ kind: 'source', value: name })}
        />
      );
    case 'string': {
      if (input.control === 'timeframe') {
        return (
          <Choices
            id={id}
            value={current.value}
            disabled={disabled}
            choices={timeframeChoices(m).map(([value, title]) => ({ value, title }))}
            onChange={(value) => set({ kind: 'string', value })}
          />
        );
      }
      if (input.control === 'text_area') {
        return (
          <textarea
            id={id}
            value={current.value}
            rows={3}
            disabled={disabled}
            placeholder={label}
            onChange={(event) => set({ kind: 'string', value: event.target.value })}
            className="w-[220px] rounded-md border border-card-border bg-well px-2 py-1 text-text outline-none focus:border-selected-stroke disabled:opacity-50"
          />
        );
      }
      const invalid = input.control === 'session' && !sessionIsValid(current.value);
      const placeholder =
        input.control === 'symbol'
          ? m.pineSettings.inputs.symbolPlaceholder
          : input.control === 'session'
            ? '0930-1600'
            : label;
      return (
        <input
          id={id}
          value={current.value}
          disabled={disabled}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          title={invalid ? m.pineSettings.inputs.sessionHint : undefined}
          onChange={(event) => set({ kind: 'string', value: event.target.value })}
          className={cx(FIELD, 'w-[150px]', invalid && 'border-down text-down')}
        />
      );
    }
  }
}

/** One input's row: its title, its tooltip, and what edits it. */
function InputRow({
  input,
  current,
  disabled,
  onEdit,
  onPick,
}: {
  readonly input: InputDefinition;
  readonly current: StoredInput;
  readonly disabled: boolean;
  readonly onEdit: (edit: InputEdit) => void;
  readonly onPick: ((inputId: string) => void) | undefined;
}) {
  const m = useMessages();
  const id = useId();
  const label = input.title ?? input.id;
  return (
    <div
      className={cx(
        'flex min-h-10 items-center gap-3 rounded-card border border-card-border bg-card px-3 py-1.5 coarse:min-h-12',
        disabled && 'text-text-tertiary',
      )}
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <label htmlFor={id} className="truncate">
          {label}
        </label>
        {input.tooltip === null ? null : (
          <span className="truncate text-caption text-text-secondary">{input.tooltip}</span>
        )}
      </span>
      <Control
        id={id}
        input={input}
        label={label}
        current={current}
        disabled={disabled}
        set={(value) => onEdit({ kind: 'set', id: input.id, value })}
      />
      {onPick === undefined || !placeable(input) ? null : (
        <button
          type="button"
          aria-label={m.pineSettings.inputs.pickOnChart(label)}
          title={m.pineSettings.inputs.pickOnChart(label)}
          disabled={disabled}
          onClick={() => onPick(input.id)}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-text-secondary hover:bg-hover hover:text-text disabled:opacity-50 coarse:size-11"
        >
          <Crosshair size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}

/** The Inputs tab. */
export function InputsPage({ inputs, values, active, onEdit, onPick }: InputsPageProps) {
  return (
    <div className="flex flex-col gap-2">
      {groups(inputs).map((group) => (
        <section key={group.title ?? ''} className="flex flex-col gap-2">
          {group.title === null ? null : (
            <h3 className="pt-1.5 text-caption font-semibold text-text-secondary">{group.title}</h3>
          )}
          {group.inputs.map((input) => (
            <InputRow
              key={input.id}
              input={input}
              current={values[input.id] ?? input.defaultValue}
              disabled={active[input.id] === false}
              onEdit={onEdit}
              onPick={onPick}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

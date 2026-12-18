// Ported from DegenView src/ui/kit/ticker_icon.rs (`monogram_with`), src/ui/kit/hints.rs
// (`hint_row`) and src/ui/chart/symbol_picker/mod.rs (`filter_menu`, `filter_button`)
// (GPL-3.0-only).
// The picker's small parts: monogram artwork, flat colourless Perp badge, footer key hints, and
// menus (Spot/Perps, Country) that fit their rows, and the row of connectors under the tabs.
import { SOURCE_DISPLAY_NAMES, type SourceId } from '@md/protocol/base';
import type { SearchInstrumentFilter } from '@md/protocol/market';
import { ChevronDown, Globe, Layers } from 'lucide-react';
import { useMessages } from '../../i18n/index.ts';
import { cx } from '../../ui/cx.ts';
import { Menu } from '../../ui/Menu.tsx';
import { Choice, Choices } from '../chart/controls.tsx';
import { COUNTRY_OPTIONS, PICKER_SOURCES } from './scope.ts';

function initials(text: string): string {
  return [...text]
    .filter((char) => /[\p{L}\p{N}]/u.test(char))
    .slice(0, 2)
    .join('')
    .toUpperCase();
}

export function Monogram({ text, size }: { readonly text: string; readonly size: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-full bg-well font-bold text-text-secondary"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
    >
      {initials(text)}
    </span>
  );
}

/** Flat, colourless Perp badge for perpetual contract rows. */
export function PerpBadge() {
  const m = useMessages();
  return (
    <span className="shrink-0 rounded border border-card-border bg-well px-1.5 py-0.5 text-[11px] leading-none font-medium text-text-secondary">
      {m.symbolSearch.perpBadge}
    </span>
  );
}

export function KeyHint({
  keys,
  label,
}: {
  readonly keys: readonly string[];
  readonly label: string;
}) {
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5">
      {keys.map((key) => (
        <kbd
          key={key}
          className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-card-border px-1 font-sans text-[11px] text-text-secondary"
        >
          {key}
        </kbd>
      ))}
      <span className="truncate">{label}</span>
    </span>
  );
}

const ALL_VALUE = 'all';

function ConnectorChip({
  label,
  chosen,
  onPress,
}: {
  readonly label: string;
  readonly chosen: boolean;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onPress}
      className={cx(
        'inline-flex h-7 shrink-0 items-center rounded-md border px-2.5 text-[13px] whitespace-nowrap select-none coarse:min-h-11 coarse:min-w-11 coarse:justify-center',
        chosen
          ? 'border-selected-stroke bg-selected font-semibold text-text'
          : 'border-separator font-medium text-text-secondary hover:bg-hover hover:text-text',
      )}
    >
      {label}
    </button>
  );
}

/**
 * One chip per connector the tab searches, under the tabs. A chip searches that connector alone,
 * so a slow one never holds the rest; `All` searches every connector of the tab.
 */
export function ConnectorRow({
  venue,
  sources = PICKER_SOURCES,
  onPick,
}: {
  readonly venue: SourceId | null;
  readonly sources?: readonly SourceId[];
  readonly onPick: (venue: SourceId | null) => void;
}) {
  const m = useMessages();
  return (
    <fieldset
      aria-label={m.symbolSearch.allConnectorsLabel}
      className="flex min-w-0 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-separator px-4 py-2 [scrollbar-width:thin]"
    >
      <ConnectorChip
        label={m.symbolSearch.allLabel}
        chosen={venue === null}
        onPress={() => onPick(null)}
      />
      {sources.map((source) => (
        <ConnectorChip
          key={source}
          label={SOURCE_DISPLAY_NAMES[source]}
          chosen={venue === source}
          onPress={() => onPick(source)}
        />
      ))}
    </fieldset>
  );
}

const KIND_OPTIONS = [ALL_VALUE, 'spot', 'perp'] as const;

/** Spot / Perps filter pull-down for asset classes that have both. */
export function KindFilter({
  kind,
  onPick,
}: {
  readonly kind: SearchInstrumentFilter | null;
  readonly onPick: (kind: SearchInstrumentFilter | null) => void;
}) {
  const m = useMessages();
  const f = m.symbolSearch.kindFilter;
  const label = kind === null ? f.all : kind === 'perp' ? f.perp : f.spot;
  return (
    <Menu
      align="end"
      trigger={
        <button
          type="button"
          aria-label={f.ariaLabel(label)}
          title={f.title}
          className={cx(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 select-none coarse:min-h-11',
            'hover:bg-hover data-[state=open]:bg-selected',
            kind === null ? 'text-text-secondary' : 'text-text',
          )}
        >
          <Layers size={15} aria-hidden />
          <span className="font-medium max-sm:hidden">{label}</span>
          <ChevronDown size={12} aria-hidden className="text-text-secondary" />
        </button>
      }
    >
      <Choices
        value={kind ?? ALL_VALUE}
        onChange={(chosen) => onPick(chosen === ALL_VALUE ? null : chosen)}
        options={KIND_OPTIONS}
      >
        <Choice value={ALL_VALUE} label={f.all} />
        <Choice value="spot" label={f.spot} />
        <Choice value="perp" label={f.perp} />
      </Choices>
    </Menu>
  );
}

const COUNTRY_CODES = [ALL_VALUE, ...COUNTRY_OPTIONS.map((c) => c.code)] as const;

/** Country filter pull-down for Stocks / ETFs (2-letter ISO codes, never flags). */
export function CountryFilter({
  country,
  onPick,
}: {
  readonly country: string | null;
  readonly onPick: (country: string | null) => void;
}) {
  const m = useMessages();
  const f = m.symbolSearch.countryFilter;
  const label = country === null ? f.all : country;
  return (
    <Menu
      align="end"
      trigger={
        <button
          type="button"
          aria-label={f.ariaLabel(label)}
          title={f.title}
          className={cx(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 select-none coarse:min-h-11',
            'hover:bg-hover data-[state=open]:bg-selected',
            country === null ? 'text-text-secondary' : 'text-text',
          )}
        >
          <Globe size={15} aria-hidden />
          <span className="font-medium max-sm:hidden">{label}</span>
          <ChevronDown size={12} aria-hidden className="text-text-secondary" />
        </button>
      }
    >
      <Choices
        value={country ?? ALL_VALUE}
        onChange={(chosen) => onPick(chosen === ALL_VALUE ? null : chosen)}
        options={COUNTRY_CODES}
      >
        <Choice value={ALL_VALUE} label={f.all} />
        {COUNTRY_OPTIONS.map((entry) => (
          <Choice key={entry.code} value={entry.code} label={f.countries[entry.code]} />
        ))}
      </Choices>
    </Menu>
  );
}

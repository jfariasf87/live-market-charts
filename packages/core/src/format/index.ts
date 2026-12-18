// Ported from DegenView src/format.rs (GPL-3.0-only).
// Public entry point for `@md/core/format`: the one round-half-to-even `fixed`, the one calendar,
// the app's plain text forms of prices, timestamps and counts, and a moment on a time zone's clock.

export { civilFromDays, daysFromCivil, divEuclid, remEuclid } from './calendar.ts';
export {
  decimalPlacesOf,
  plainNumber,
  type RoundingMode,
  roundedText,
  roundToIncrement,
} from './decimal.ts';
export { fixed } from './fixed.ts';
export {
  groupThousands,
  headline,
  iso8601,
  parseIso8601,
  parseTimestamp,
  plural,
  price,
  timestamp,
} from './format.ts';
export {
  COMPACT_UNITS,
  type CompactUnit,
  compact,
  parseDecimalText,
  printsNonZero,
  unsignedZero,
} from './numbers.ts';
export { withoutHiddenControls } from './text.ts';
export {
  deviceTimeZone,
  isKnownTimeZone,
  LOCAL_ZONE,
  timeZoneNames,
  type WallClock,
  type ZoneClock,
  zoneClock,
  zonedTimestamp,
} from './zone.ts';

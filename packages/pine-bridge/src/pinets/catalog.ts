// The builtin catalog on PineTS (`docs/pine-ts.md` §4.b "Catalog") and the namespace members the
// scanner's rule 7 checks calls against (§4.a.7), both read once per realm from a probe context.
import type { BuiltinCatalog, CatalogNamespace } from '@md/protocol/pine';
import { Context } from 'pinets';

/** §4.a.7: PineTS's namespaces (`syminfo` left out: a probe context has none). */
export const PINETS_NAMESPACES = [
  'ta',
  'math',
  'str',
  'array',
  'map',
  'matrix',
  'request',
  'input',
  'strategy',
  'label',
  'line',
  'box',
  'table',
  'linefill',
  'polyline',
  'color',
  'chart',
  'timeframe',
  'ticker',
  'log',
  'runtime',
] as const;

/** Functions a script calls without a namespace, which PineTS binds to the context. */
const CONTEXT_FUNCTIONS = [
  'plot',
  'plotshape',
  'plotchar',
  'plotarrow',
  'plotcandle',
  'plotbar',
  'bgcolor',
  'barcolor',
  'hline',
  'fill',
  'alert',
  'alertcondition',
  'indicator',
  'strategy',
  'library',
  'na',
  'nz',
  'fixnan',
  'timestamp',
  'max_bars_back',
] as const;

/**
 * Members of a namespace that are PineTS's plumbing, not Pine functions: `str`'s private helpers
 * of 0.14.0 (`bounded`, `charge`, `finished`) among them, which its prototype holds like the rest.
 */
const NOT_MEMBERS: ReadonlySet<string> = new Set([
  'param',
  'any',
  'constructor',
  'bounded',
  'charge',
  'finished',
]);

/**
 * Pine's named values that PineTS keeps as functions on their namespace (it transpiles `math.pi`
 * to `math.pi()`) and that no enum holds, so `constants` names them here (DegenView's catalog
 * lists them as constants too).
 */
const FUNCTION_HELD_CONSTANTS = [
  'math.e',
  'math.phi',
  'math.pi',
  'math.rphi',
  'strategy.cash',
  'strategy.fixed',
  'strategy.long',
  'strategy.percent_of_equity',
  'strategy.short',
] as const;

/** Names Pine has both as a value and as a function: `ta.tr` and `ta.tr(handle_na)`. */
const VALUE_AND_FUNCTION: ReadonlySet<string> = new Set(['ta.tr']);

/**
 * The enums of PineTS's `namespaces/Types.ts` (its default export, and the `plot` enum that
 * `ctx.pine.plot` carries), whose members are named constants.
 */
const ENUM_NAMESPACES = [
  'order',
  'currency',
  'dayofweek',
  'display',
  'shape',
  'location',
  'size',
  'format',
  'barmerge',
  'xloc',
  'yloc',
  'extend',
  'text',
  'font',
  'adjustment',
  'backadjustment',
  'earnings',
  'dividends',
  'splits',
  'position',
  'scale',
  'settlement_as_close',
  'plot',
] as const;

/** Objects whose `style_*` members are constants beside their functions. */
const STYLE_NAMESPACES = ['hline', 'line', 'label'] as const;

/** `alert.freq_*`, which PineTS's transpiler reads itself (no `alert` object holds them). */
const ALERT_FREQUENCIES = [
  'alert.freq_all',
  'alert.freq_once_per_bar',
  'alert.freq_once_per_bar_close',
] as const;

/** The 17 named colours (`color.red`). */
const COLOR_NAMES = [
  'aqua',
  'black',
  'blue',
  'fuchsia',
  'gray',
  'green',
  'lime',
  'maroon',
  'navy',
  'olive',
  'orange',
  'purple',
  'red',
  'silver',
  'teal',
  'white',
  'yellow',
] as const;

/** Pine's built-in variables, as DegenView's catalog lists them (`symbol_catalog::VARIABLES`). */
const VARIABLES = [
  'bar_index',
  'barstate.isconfirmed',
  'barstate.isfirst',
  'barstate.ishistory',
  'barstate.islast',
  'barstate.islastconfirmedhistory',
  'barstate.isnew',
  'barstate.isrealtime',
  'box.all',
  'chart.bg_color',
  'chart.fg_color',
  'chart.is_heikinashi',
  'chart.is_kagi',
  'chart.is_linebreak',
  'chart.is_pnf',
  'chart.is_range',
  'chart.is_renko',
  'chart.is_standard',
  'chart.left_visible_bar_time',
  'chart.right_visible_bar_time',
  'close',
  'dayofmonth',
  'dayofweek',
  'high',
  'hl2',
  'hlc3',
  'hlcc4',
  'hour',
  'label.all',
  'last_bar_index',
  'last_bar_time',
  'line.all',
  'linefill.all',
  'low',
  'minute',
  'month',
  'ohlc4',
  'open',
  'polyline.all',
  'runtime.calculation.mode',
  'second',
  'session.isfirstbar',
  'session.isfirstbar_regular',
  'session.islastbar',
  'session.islastbar_regular',
  'session.ismarket',
  'session.ispostmarket',
  'session.ispremarket',
  'strategy.account_currency',
  'strategy.avg_losing_trade',
  'strategy.avg_losing_trade_percent',
  'strategy.avg_trade',
  'strategy.avg_trade_percent',
  'strategy.avg_winning_trade',
  'strategy.avg_winning_trade_percent',
  'strategy.closedtrades',
  'strategy.closedtrades.first_index',
  'strategy.equity',
  'strategy.eventrades',
  'strategy.grossloss',
  'strategy.grossloss_percent',
  'strategy.grossprofit',
  'strategy.grossprofit_percent',
  'strategy.initial_capital',
  'strategy.losstrades',
  'strategy.margin_liquidation_price',
  'strategy.max_contracts_held_all',
  'strategy.max_contracts_held_long',
  'strategy.max_contracts_held_short',
  'strategy.max_drawdown',
  'strategy.max_drawdown_percent',
  'strategy.max_runup',
  'strategy.max_runup_percent',
  'strategy.netprofit',
  'strategy.netprofit_percent',
  'strategy.openprofit',
  'strategy.openprofit_percent',
  'strategy.opentrades',
  'strategy.opentrades.capital_held',
  'strategy.position_avg_price',
  'strategy.position_entry_name',
  'strategy.position_size',
  'strategy.wintrades',
  'syminfo.basecurrency',
  'syminfo.currency',
  'syminfo.current_contract',
  'syminfo.description',
  'syminfo.expiration_date',
  'syminfo.main_tickerid',
  'syminfo.mincontract',
  'syminfo.minmove',
  'syminfo.mintick',
  'syminfo.pointvalue',
  'syminfo.prefix',
  'syminfo.pricescale',
  'syminfo.root',
  'syminfo.session',
  'syminfo.ticker',
  'syminfo.tickerid',
  'syminfo.timezone',
  'syminfo.type',
  'syminfo.volumetype',
  'ta.accdist',
  'ta.iii',
  'ta.nvi',
  'ta.obv',
  'ta.pvi',
  'ta.pvt',
  'ta.tr',
  'ta.wad',
  'ta.wvad',
  'table.all',
  'time',
  'time_close',
  'time_tradingday',
  'timeframe.isdaily',
  'timeframe.isdwm',
  'timeframe.isintraday',
  'timeframe.isminutes',
  'timeframe.ismonthly',
  'timeframe.isseconds',
  'timeframe.isticks',
  'timeframe.isweekly',
  'timeframe.main_period',
  'timeframe.multiplier',
  'timeframe.period',
  'timenow',
  'volume',
  'weekofyear',
  'year',
] as const;

/** Pine's type names, as DegenView's catalog lists them. */
const TYPES = [
  'array',
  'bool',
  'box',
  'chart.point',
  'color',
  'float',
  'footprint',
  'int',
  'label',
  'line',
  'linefill',
  'map',
  'matrix',
  'object',
  'polyline',
  'string',
  'table',
  'volume_row',
] as const;

type Namespace = Readonly<Record<string, unknown>>;

let probe: Namespace | null = null;

/** `ctx.pine` of a context over no bars: what PineTS binds for every script in this realm. */
function probePine(): Namespace {
  if (probe !== null) return probe;
  const pine: Namespace = new Context({ marketData: [], source: [] }).pine;
  probe = pine;
  return pine;
}

function namespaceOf(pine: Namespace, name: string): Namespace | null {
  const value = pine[name];
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? (value as Namespace)
    : null;
}

/** Every property name of `object` and its prototypes, up to (not including) `Object.prototype`. */
function propertyNames(object: Namespace): string[] {
  const names = new Set<string>();
  for (
    let current: object | null = object;
    current !== null && current !== Object.prototype && current !== Function.prototype;
    current = Object.getPrototypeOf(current)
  ) {
    for (const name of Object.getOwnPropertyNames(current)) names.add(name);
  }
  return [...names];
}

/** A property read that a getter cannot break: `undefined` when it throws. */
function read(object: Namespace, name: string): unknown {
  try {
    return object[name];
  } catch {
    return undefined;
  }
}

function sorted(names: Iterable<string>): string[] {
  return [...new Set(names)].sort();
}

/** §4.b "Catalog": a namespace's members, the functions it holds that a script may call. */
function functionMembers(pine: Namespace, name: string): string[] {
  const namespace = namespaceOf(pine, name);
  if (namespace === null) return [];
  return sorted(
    propertyNames(namespace).filter(
      (member) =>
        !NOT_MEMBERS.has(member) &&
        !member.startsWith('_') &&
        typeof read(namespace, member) === 'function',
    ),
  );
}

/** Members holding a string or a number, by name (a numeric enum's reverse keys left out). */
function valueMembers(pine: Namespace, name: string, prefix: string): string[] {
  const namespace = namespaceOf(pine, name);
  if (namespace === null) return [];
  return propertyNames(namespace)
    .filter((member) => {
      if (!member.startsWith(prefix) || member.startsWith('_') || /^\d+$/.test(member)) {
        return false;
      }
      const value = read(namespace, member);
      return typeof value === 'string' || typeof value === 'number';
    })
    .map((member) => `${name}.${member}`);
}

function freeze<T>(items: T[]): T[] {
  return Object.freeze(items) as T[];
}

let built: BuiltinCatalog | null = null;

/** `PineEngine.catalog` on PineTS: built once per realm and shared, so frozen. */
export function catalog(): BuiltinCatalog {
  if (built !== null) return built;
  const pine = probePine();
  const constants = sorted([
    ...ENUM_NAMESPACES.flatMap((name) => valueMembers(pine, name, '')),
    ...STYLE_NAMESPACES.flatMap((name) => valueMembers(pine, name, 'style_')),
    ...ALERT_FREQUENCIES,
    ...COLOR_NAMES.map((name) => `color.${name}`),
    ...FUNCTION_HELD_CONSTANTS,
  ]);
  // PineTS holds many of Pine's values as functions (`color.red`, `strategy.netprofit`), and an
  // editor must not offer them as calls. Its own camelCase helpers (`log.logFormat`) are not Pine.
  const values = new Set<string>([...constants, ...VARIABLES]);
  const isPineFunction = (dotted: string): boolean =>
    !/[A-Z]/.test(dotted) && (!values.has(dotted) || VALUE_AND_FUNCTION.has(dotted));
  const namespaces: CatalogNamespace[] = PINETS_NAMESPACES.map((name) =>
    Object.freeze({
      name,
      members: freeze(
        functionMembers(pine, name).filter((member) => isPineFunction(`${name}.${member}`)),
      ),
    }),
  );
  const functions = sorted([
    ...namespaces.flatMap((namespace) =>
      namespace.members.map((member) => `${namespace.name}.${member}`),
    ),
    ...CONTEXT_FUNCTIONS,
  ]);
  built = Object.freeze({
    functions: freeze(functions),
    variables: freeze([...VARIABLES]),
    constants: freeze(constants),
    types: freeze([...TYPES]),
    namespaces: freeze(namespaces),
  });
  return built;
}

let members: ReadonlyMap<string, ReadonlySet<string>> | null = null;

/**
 * §4.a.7's `knownMembers`: for each namespace, every name `MEMBER in ctx.pine[NS]` accepts on
 * the probe context (inherited ones too, `Object.prototype`'s included, as `in` sees them).
 */
export function knownMembers(): ReadonlyMap<string, ReadonlySet<string>> {
  if (members !== null) return members;
  const pine = probePine();
  const map = new Map<string, ReadonlySet<string>>();
  for (const name of PINETS_NAMESPACES) {
    const namespace = namespaceOf(pine, name);
    if (namespace === null) continue;
    const names = new Set<string>();
    for (let current: object | null = namespace; current !== null; ) {
      for (const member of Object.getOwnPropertyNames(current)) names.add(member);
      current = Object.getPrototypeOf(current);
    }
    map.set(name, names);
  }
  members = map;
  return members;
}

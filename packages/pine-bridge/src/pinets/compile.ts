// `compile` on PineTS (`docs/pine-ts.md` §4.b): the version gate, the size and nesting guards, the
// lexer, the scanner, then PineTS's transpiler; the inputs from PineTS's metadata (§4.b.8) with
// the `active` check of §4.c.
import { lex } from '@md/pine-lang/lexer';
import {
  type ActiveExpr,
  type EnumMember,
  type ScannedInput,
  type ScanResult,
  scan,
} from '@md/pine-lang/scan';
import type { StoredInput } from '@md/protocol/base';
import type {
  AlertCallSite,
  CompileResult,
  Diagnostic,
  InputControl,
  InputDefinition,
  InputKind,
  LibrarySource,
} from '@md/protocol/pine';
import { Indicator, type IPineInput } from 'pinets';
import { checkActive, type InputLookup } from './activity.ts';
import { knownMembers } from './catalog.ts';
import { packColor } from './convert.ts';
import { pinetsDiagnostic, sourceSizeDiagnostic, versionDiagnostic } from './diagnostics.ts';
import { createImportResolver, extractPineVersion } from './libraries.ts';
import { checkNesting } from './precheck.ts';

export interface CompileOptions {
  /** Where `import user/Name/version` finds its libraries; without it an import fails (PINE5005). */
  readonly libraries?: LibrarySource;
}

/** One input `compile` lists, with what PT-09's `createInstance` and `inputActivity` need of it. */
export interface CompiledInput {
  readonly definition: InputDefinition;
  readonly scanned: ScannedInput;
  readonly meta: IPineInput;
  /** The `active` condition that survived §4.c's check, `null` when the input has none. */
  readonly condition: ActiveExpr | null;
}

/** §4.b steps 1 to 6, before they are shaped into a `CompileResult`. */
export interface CompiledSource {
  /** In the order found: the guard that stopped, or the lexer's, the scanner's, PineTS's, PINE7001. */
  readonly diagnostics: readonly Diagnostic[];
  /** The scanner's result, read even from a source that fails a step (its declaration). */
  readonly scan: ScanResult;
  /** The script PineTS transpiled, `null` when a step stopped before PineTS or PineTS failed. */
  readonly indicator: Indicator | null;
  /** `[]` unless every step passed. */
  readonly inputs: readonly CompiledInput[];
}

/** How a value of each input is stored (§4.b.8's `defaultValue` column). */
type ValueRule = 'int' | 'float' | 'bool' | 'string' | 'color' | 'source' | 'enum';

interface InputShape {
  readonly kind: InputKind;
  readonly control: InputControl;
  readonly value: ValueRule;
}

const INT: InputShape = { kind: 'int', control: 'standard', value: 'int' };
const FLOAT: InputShape = { kind: 'float', control: 'standard', value: 'float' };
const BOOL: InputShape = { kind: 'bool', control: 'standard', value: 'bool' };
const STRING: InputShape = { kind: 'string', control: 'standard', value: 'string' };
const COLOR: InputShape = { kind: 'color', control: 'standard', value: 'color' };

/** §4.b.8 by callee. */
const CALLEE_SHAPES: ReadonlyMap<string, InputShape> = new Map([
  ['input.int', INT],
  ['input.float', FLOAT],
  ['input.price', { kind: 'float', control: 'price', value: 'float' }],
  ['input.bool', BOOL],
  ['input.string', STRING],
  ['input.color', COLOR],
  ['input.source', { kind: 'string', control: 'standard', value: 'source' }],
  ['input.enum', { kind: 'string', control: 'standard', value: 'enum' }],
  ['input.time', { kind: 'time', control: 'standard', value: 'int' }],
  ['input.symbol', { kind: 'string', control: 'symbol', value: 'string' }],
  ['input.timeframe', { kind: 'string', control: 'timeframe', value: 'string' }],
  ['input.session', { kind: 'string', control: 'session', value: 'string' }],
  ['input.text_area', { kind: 'string', control: 'text_area', value: 'string' }],
]);

/** §4.b.8's last row: `input()` by the `type` PineTS read from its default. */
const GENERIC_SHAPES: ReadonlyMap<string, InputShape> = new Map([
  ['int', INT],
  ['float', FLOAT],
  ['source', { kind: 'float', control: 'standard', value: 'source' }],
  ['bool', BOOL],
  ['string', STRING],
  ['color', COLOR],
]);

function shapeOf(callee: string, meta: IPineInput): InputShape | undefined {
  return callee === 'input' ? GENERIC_SHAPES.get(meta.type) : CALLEE_SHAPES.get(callee);
}

/**
 * A PineTS value as a `StoredInput` of `rule`, `null` when it is not one (PineTS leaves `defval`
 * out when the script computes it). A whole float is an `int` when `wholeIsInt`.
 */
function stored(
  rule: Exclude<ValueRule, 'enum'>,
  value: unknown,
  wholeIsInt: boolean,
): StoredInput | null {
  switch (rule) {
    case 'int':
      return Number.isSafeInteger(value) ? { kind: 'int', value: value as number } : null;
    case 'float':
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      return wholeIsInt && Number.isSafeInteger(value)
        ? { kind: 'int', value }
        : { kind: 'float', value };
    case 'bool':
      return typeof value === 'boolean' ? { kind: 'bool', value } : null;
    case 'string':
      return typeof value === 'string' ? { kind: 'string', value } : null;
    case 'source':
      return typeof value === 'string' ? { kind: 'source', value } : null;
    case 'color':
      return { kind: 'color', value: packColor(value, 0) ?? 0 };
  }
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** `Mode.fast` → `Mode` and `fast`. */
function splitMember(dotted: string): readonly [string, string] {
  const dot = dotted.lastIndexOf('.');
  return [dotted.slice(0, Math.max(dot, 0)), dotted.slice(dot + 1)];
}

interface Choices {
  readonly options: StoredInput[] | null;
  readonly optionTitles: string[] | null;
}

/**
 * An enum input's choices: the `options` the script lists, else every member of the default's
 * enum, as `Enum.member` strings titled as the enum declares them. An enum the scanner does not
 * see (an imported one) titles a member by its name.
 */
function enumChoices(
  input: ScannedInput,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): Choices {
  let names = input.enumOptions;
  if (names === null && input.enumDefault !== null) {
    const [enumName] = splitMember(input.enumDefault);
    names = enums.get(enumName)?.map((member) => `${enumName}.${member.name}`) ?? null;
  }
  if (names === null) return { options: null, optionTitles: null };
  return {
    options: names.map((value) => ({ kind: 'string', value })),
    optionTitles: names.map((dotted) => {
      const [enumName, memberName] = splitMember(dotted);
      return enums.get(enumName)?.find((member) => member.name === memberName)?.title ?? memberName;
    }),
  };
}

function choices(
  shape: InputShape,
  input: ScannedInput,
  meta: IPineInput,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
): Choices {
  if (shape.value === 'enum') return enumChoices(input, enums);
  if (shape.value === 'source' || !Array.isArray(meta.options)) {
    return { options: null, optionTitles: null };
  }
  const options: StoredInput[] = [];
  for (const option of meta.options) {
    const value = stored(shape.value, option, true);
    if (value !== null) options.push(value);
  }
  return { options, optionTitles: null };
}

/** An enum's default is the scanner's `Enum.member`; PineTS gives the member's title instead. */
function defaultOf(shape: InputShape, input: ScannedInput, meta: IPineInput): StoredInput | null {
  if (shape.value !== 'enum') return stored(shape.value, meta.defval, input.defaultIsIntLiteral);
  return input.enumDefault === null ? null : { kind: 'string', value: input.enumDefault };
}

/** §4.b.8: the definition of a scanner input from its PineTS metadata, `null` when it has none. */
function definitionOf(
  input: ScannedInput,
  meta: IPineInput,
  enums: ReadonlyMap<string, readonly EnumMember[]>,
  hasActiveCondition: boolean,
): InputDefinition | null {
  const shape = shapeOf(input.callee, meta);
  if (shape === undefined) return null;
  const defaultValue = defaultOf(shape, input, meta);
  if (defaultValue === null) return null;
  return {
    id: input.id,
    kind: shape.kind,
    control: shape.control,
    defaultValue,
    title: text(meta.title),
    tooltip: text(meta.tooltip),
    group: text(meta.group),
    inline: text(meta.inline),
    confirm: meta.confirm === true,
    minValue: finiteNumber(meta.minval),
    maxValue: finiteNumber(meta.maxval),
    step: finiteNumber(meta.step),
    ...choices(shape, input, meta, enums),
    hasActiveCondition,
  };
}

function isError(diagnostic: Diagnostic): boolean {
  return diagnostic.severity === 'error';
}

/**
 * §4.b steps 1 to 6 (`createInstance` takes the same steps): every guard that stops before
 * PineTS, PineTS's transpile, and the inputs. PineTS is never handed a source the version gate
 * refuses (B1).
 */
export async function compileSource(
  source: string,
  options: CompileOptions = {},
): Promise<CompiledSource> {
  const scanned = scan(source, { knownMembers: knownMembers() });
  const stop = (diagnostics: readonly Diagnostic[]): CompiledSource => ({
    diagnostics,
    scan: scanned,
    indicator: null,
    inputs: [],
  });

  const gate = versionDiagnostic(extractPineVersion(source));
  if (gate !== null) return stop([gate]);
  const size = sourceSizeDiagnostic(source);
  if (size !== null) return stop([size]);
  const nesting = checkNesting(source);
  if (!nesting.ok) return stop([nesting.diagnostic]);

  const diagnostics = [...lex(source).diagnostics];
  if (diagnostics.some(isError)) return stop(diagnostics);
  diagnostics.push(...scanned.diagnostics);
  if (diagnostics.some(isError)) return stop(diagnostics);

  let indicator: Indicator;
  let metas: IPineInput[];
  try {
    indicator = new Indicator(source);
    const resolver =
      options.libraries === undefined ? null : createImportResolver(options.libraries);
    await indicator.resolveImports(resolver);
    indicator.prepare();
    metas = indicator.getInputsMeta();
  } catch (thrown) {
    return stop([...diagnostics, pinetsDiagnostic(thrown, source)]);
  }

  const inputs: CompiledInput[] = [];
  const listed = new Map<string, InputDefinition>();
  const defaults: InputLookup = (id) => listed.get(id)?.defaultValue;
  for (const input of scanned.inputs) {
    // Two declarations of one name (in an `if` and its `else`) share a stored value and PineTS's
    // override key, so the first one stands for both.
    if (listed.has(input.id)) continue;
    const meta = metas.find((entry) => entry.varId === input.id);
    if (meta === undefined) continue;
    const check = checkActive(input, defaults);
    const definition = definitionOf(input, meta, scanned.enums, check.condition !== null);
    if (definition === null) continue;
    if (check.diagnostic !== null) diagnostics.push(check.diagnostic);
    inputs.push({ definition, scanned: input, meta, condition: check.condition });
    listed.set(input.id, definition);
  }
  return { diagnostics, scan: scanned, indicator, inputs };
}

function alertSite(site: AlertCallSite): AlertCallSite {
  return {
    frequency: site.frequency,
    isCondition: site.isCondition,
    range: site.range,
    title: site.title,
    message: site.message,
  };
}

/** `PineEngine.compile` on PineTS (§4.b step 7). */
export async function compile(
  source: string,
  options: CompileOptions = {},
): Promise<CompileResult> {
  const compiled = await compileSource(source, options);
  return {
    diagnostics: [...compiled.diagnostics],
    declaration: compiled.scan.declaration,
    inputs: compiled.inputs.map((input) => input.definition),
    alertSites: compiled.scan.alertSites.map(alertSite),
  };
}

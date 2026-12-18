// Ported from DegenView src/pine/compiler/{program.rs,mod.rs,registry.rs,symbol_catalog.rs} and
// src/pine/builtins/mod.rs (`input_type`, `input_control`) (GPL-3.0-only).
// What compiling a script tells the host: its declaration, inputs, alert calls and problems, and
// the builtin names an editor completes.
import { z } from 'zod';
import { StoredInput } from '../base/index.ts';
import { AlertCallSite } from './alerts.ts';
import { Diagnostic } from './source.ts';
import { StrategySettings } from './strategy.ts';

/** `ScriptType`: which declaration the script starts with. */
export const SCRIPT_TYPES = ['indicator', 'strategy', 'library'] as const;
export const ScriptType = z.enum(SCRIPT_TYPES);
export type ScriptType = z.infer<typeof ScriptType>;

/**
 * The script's `indicator()`, `strategy()` or `library()` call (`DeclarationMetadata`). A script
 * whose declaration could not be read has the default one: an indicator with an empty title.
 */
export const Declaration = z.object({
  /** `DeclarationMetadata::script_type`. */
  scriptType: ScriptType,
  /** `DeclarationMetadata::pine_version`: the `//@version=` number. */
  pineVersion: z.int().nullable(),
  /** `DeclarationMetadata::title`. */
  title: z.string(),
  /** `DeclarationMetadata::short_title` (`shorttitle`). */
  shortTitle: z.string().nullable(),
  /** `DeclarationMetadata::overlay`: drawn on the main chart rather than in a pane of its own. */
  overlay: z.boolean(),
  /** `DeclarationMetadata::format`: the `format.*` constant's text. */
  format: z.string().nullable(),
  /** `DeclarationMetadata::precision`. */
  precision: z.int().nullable(),
  /** `DeclarationMetadata::max_bars_back`. */
  maxBarsBack: z.int().nullable(),
  /** `DeclarationMetadata::max_lines_count`; `null` keeps the engine's 50. */
  maxLinesCount: z.int().nullable(),
  /** `DeclarationMetadata::max_labels_count`; `null` keeps the engine's 50. */
  maxLabelsCount: z.int().nullable(),
  /** `DeclarationMetadata::max_boxes_count`; `null` keeps the engine's 50. */
  maxBoxesCount: z.int().nullable(),
  /** `DeclarationMetadata::max_polylines_count`; `null` keeps the engine's 50. */
  maxPolylinesCount: z.int().nullable(),
  /** `DeclarationMetadata::behind_chart`: an overlay's visuals sit behind the candles. */
  behindChart: z.boolean().nullable(),
  /** `DeclarationMetadata::strategy`: present exactly for `strategy()` scripts. */
  strategy: StrategySettings.nullable(),
});
export type Declaration = z.infer<typeof Declaration>;

/**
 * An input's value type (`InputDefinition::kind`, a `ValueType`). `input.*` functions give only
 * these (`builtins::input_type`): `input.source`, `input.enum`, `input.symbol`, `input.session`,
 * `input.timeframe` and `input.text_area` are strings, `input.price` is a float, and the generic
 * `input()` takes its default value's type (a series default makes it a float).
 */
export const INPUT_KINDS = ['int', 'float', 'bool', 'string', 'color', 'time'] as const;
export const InputKind = z.enum(INPUT_KINDS);
export type InputKind = z.infer<typeof InputKind>;

/**
 * `InputControl`: what edits an input beyond its value type. `price` is `input.price`'s float;
 * `symbol`, `timeframe`, `session` and `text_area` are strings with controls of their own.
 */
export const INPUT_CONTROLS = [
  'standard',
  'price',
  'symbol',
  'timeframe',
  'session',
  'text_area',
] as const;
export const InputControl = z.enum(INPUT_CONTROLS);
export type InputControl = z.infer<typeof InputControl>;

/** One `input.*()` call of a script (`InputDefinition`), in declaration order. */
export const InputDefinition = z
  .object({
    /** `InputDefinition::id`: the variable the input is assigned to, which keys stored values. */
    id: z.string().min(1),
    /** `InputDefinition::kind`. */
    kind: InputKind,
    /** `InputDefinition::control`. */
    control: InputControl,
    /**
     * `InputDefinition::default_value` as a `StoredInput`: a `source` default for `input.source`
     * (and `input()` of a series), a `string` holding `Enum.member` for `input.enum`, an `int` of
     * epoch ms for `input.time`. A float input may have an `int` default when the script wrote one.
     */
    defaultValue: StoredInput,
    /** `InputDefinition::title`; `null` shows the id. */
    title: z.string().nullable(),
    /** `InputDefinition::tooltip`. */
    tooltip: z.string().nullable(),
    /** `InputDefinition::group`: inputs sharing one are shown under its heading. */
    group: z.string().nullable(),
    /** `InputDefinition::inline`: inputs sharing one are shown on one row. */
    inline: z.string().nullable(),
    /** `InputDefinition::confirm`: the input is asked for when the script is added. */
    confirm: z.boolean(),
    /** `InputDefinition::min_value` (`minval`). */
    minValue: z.number().nullable(),
    /** `InputDefinition::max_value` (`maxval`). */
    maxValue: z.number().nullable(),
    /** `InputDefinition::step`. */
    step: z.number().nullable(),
    /** `InputDefinition::options`: the values to pick from; `null` for a free input. */
    options: z.array(StoredInput).nullable(),
    /** `InputDefinition::option_titles`: what to show for each option (`input.enum` titles). */
    optionTitles: z.array(z.string()).nullable(),
    /**
     * Whether the input has an `active` condition (`InputDefinition::active.is_some()`). The
     * condition is an expression over the inputs above it, which stays inside the engine: ask
     * `input_activity` whether it holds for the values being edited.
     */
    hasActiveCondition: z.boolean(),
  })
  .superRefine((input, ctx) => {
    if (input.optionTitles !== null && input.optionTitles.length !== input.options?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['optionTitles'],
        message: 'optionTitles needs exactly one title per option',
      });
    }
  });
export type InputDefinition = z.infer<typeof InputDefinition>;

/** Input values by input id, as a chart instance stores them; a missing id runs at its default. */
export const InputValues = z.record(z.string().min(1), StoredInput);
export type InputValues = z.infer<typeof InputValues>;

/**
 * What compiling a script says (from `CompiledProgram`). The script is valid when no diagnostic
 * is an `error` (`CompiledProgram::is_valid`).
 */
export const CompileResult = z.object({
  /** `CompiledProgram::diagnostics`: errors and warnings, in the order the compiler found them. */
  diagnostics: z.array(Diagnostic),
  /** `CompiledProgram::declaration`. */
  declaration: Declaration,
  /** `CompiledProgram::input_schema.inputs`. */
  inputs: z.array(InputDefinition),
  /** `builtins::alert::call::call_sites` of the program: every alert call in source order. */
  alertSites: z.array(AlertCallSite),
});
export type CompileResult = z.infer<typeof CompileResult>;

/** A builtin namespace and the functions DegenView registers in it. */
export const CatalogNamespace = z.object({
  /** The namespace, `ta` (a `registry::CLOSED` entry). */
  name: z.string().min(1),
  /** `registry::members(name)` without the `name.` prefix: `sma`, `ema`, … */
  members: z.array(z.string().min(1)),
});
export type CatalogNamespace = z.infer<typeof CatalogNamespace>;

/** The builtin names an editor offers (the compiler's registry and symbol catalog). */
export const BuiltinCatalog = z.object({
  /** `registry::all_functions()`: every builtin function DegenView runs, dotted, sorted. */
  functions: z.array(z.string().min(1)),
  /** `symbol_catalog::VARIABLES`: values that change per bar or symbol (`close`, `bar_index`). */
  variables: z.array(z.string().min(1)),
  /** Named constants (`color.red`, `shape.circle`, `xloc.bar_time`): `registry::is_value` names. */
  constants: z.array(z.string().min(1)),
  /** Type names a declaration can use: `ValueType`s and `symbol_catalog::OBJECT_TYPES`. */
  types: z.array(z.string().min(1)),
  /** The closed namespaces with their functions (`registry::CLOSED`). */
  namespaces: z.array(CatalogNamespace),
});
export type BuiltinCatalog = z.infer<typeof BuiltinCatalog>;

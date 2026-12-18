import type { AlertCallSite, Declaration, Diagnostic, SourceRange } from '@md/protocol/pine';
import type { Token } from '../lexer/index.ts';

export interface ScanOptions {
  /**
   * The members of each PineTS namespace (§4.a rule 7), which the adapter probes from PineTS and
   * passes in, so this module never imports PineTS. Absent: rule 7 is skipped.
   */
  readonly knownMembers?: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface EnumMember {
  readonly name: string;
  readonly title: string;
}

export type ActiveUnaryOp = '-' | 'not';

export type ActiveBinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'and'
  | 'or';

/** An `active` condition, bound (§4.c): inputs by id, everything else folded to a constant. */
export type ActiveExpr =
  | { readonly kind: 'literal'; readonly value: number | string | boolean }
  | { readonly kind: 'input'; readonly id: string }
  | { readonly kind: 'unary'; readonly op: ActiveUnaryOp; readonly operand: ActiveExpr }
  | {
      readonly kind: 'binary';
      readonly op: ActiveBinaryOp;
      readonly left: ActiveExpr;
      readonly right: ActiveExpr;
    }
  | {
      readonly kind: 'ternary';
      readonly test: ActiveExpr;
      readonly then: ActiveExpr;
      readonly else: ActiveExpr;
    };

export interface ScannedInput {
  readonly id: string;
  readonly callee: string;
  readonly defaultIsIntLiteral: boolean;
  readonly enumDefault: string | null;
  readonly enumOptions: readonly string[] | null;
  readonly active: ActiveExpr | 'unreadable' | null;
  readonly activeRange: SourceRange | null;
  readonly range: SourceRange;
}

export interface ScannedAlertSite extends AlertCallSite {
  readonly pinetsId: string;
}

export type OutputSiteKind =
  | 'plot'
  | 'hline'
  | 'fill'
  | 'marker'
  | 'arrow'
  | 'candle'
  | 'background'
  | 'bar_color';

export interface OutputSite {
  readonly id: number;
  readonly kind: OutputSiteKind;
  readonly callee: string;
  readonly pinetsId: string;
  readonly range: SourceRange;
}

export interface ScanResult {
  /** PineTS's own rule (§4.b.1): the first line matching `/^\s*\/\/\s*@version\s*=\s*(\d+)\s*$/im`. */
  readonly pineVersion: number | null;
  /** `Declaration` with `pineVersion` filled from the field above. */
  readonly declaration: Declaration;
  /** Problems the scanner finds itself: PINE3001, PINE3002, PINE9001, PINE5006, PINE5007. */
  readonly diagnostics: Diagnostic[];
  /** `enum` declarations at the top level, by name. */
  readonly enums: ReadonlyMap<string, readonly EnumMember[]>;
  /** The inputs DegenView lists (top-level declarations whose whole value is an input call). */
  readonly inputs: readonly ScannedInput[];
  /** `alert()` and `alertcondition()` calls in source order: `AlertCallSite` plus PineTS's id. */
  readonly alertSites: readonly ScannedAlertSite[];
  /** Output calls, in PineTS's numbering order (closing parenthesis), with our ids. */
  readonly outputs: readonly OutputSite[];
  /** `request.security_lower_tf` or `request.footprint` appears (§4.h.5). */
  readonly usesIntrabars: boolean;
  /** `chart.left_visible_bar_time` or `chart.right_visible_bar_time` appears. */
  readonly readsVisibleRange: boolean;
}

export type ConstValue =
  | { readonly kind: 'int'; readonly value: number }
  | { readonly kind: 'float'; readonly value: number }
  | { readonly kind: 'bool'; readonly value: boolean }
  | { readonly kind: 'string'; readonly value: string }
  | { readonly kind: 'color'; readonly value: number };

export interface Statement {
  readonly tokens: readonly Token[];
  readonly startIndex: number;
  readonly depth: number;
}

export interface ArgumentSpan {
  readonly name: string | null;
  readonly nameRange: SourceRange | null;
  readonly valueTokens: readonly Token[];
}

export interface CallSite {
  readonly parts: readonly string[];
  readonly name: string;
  readonly calleeRange: SourceRange;
  readonly startIndex: number;
  readonly openParenIndex: number;
  readonly closeParenIndex: number | null;
  readonly depth: number;
  readonly arguments: readonly ArgumentSpan[];
}

// Ported from DegenView src/pine/syntax/token.rs (GPL-3.0-only).
import type { Diagnostic, SourceRange } from '@md/protocol/pine';

export const TYPE_KEYWORDS = ['int', 'float', 'bool', 'string', 'color'] as const;
export type TypeKeywordName = (typeof TYPE_KEYWORDS)[number];

export type SimpleTokenKind =
  | 'na'
  | 'newline'
  | 'indent'
  | 'dedent'
  | 'eof'
  | 'left_paren'
  | 'right_paren'
  | 'left_bracket'
  | 'right_bracket'
  | 'comma'
  | 'dot'
  | 'question'
  | 'colon'
  | 'assign'
  | 'reassign'
  | 'plus'
  | 'minus'
  | 'star'
  | 'slash'
  | 'percent'
  | 'power'
  | 'plus_assign'
  | 'minus_assign'
  | 'star_assign'
  | 'slash_assign'
  | 'percent_assign'
  | 'equal'
  | 'not_equal'
  | 'less'
  | 'less_equal'
  | 'greater'
  | 'greater_equal'
  | 'and'
  | 'or'
  | 'not'
  | 'if'
  | 'else'
  | 'var'
  | 'varip'
  | 'for'
  | 'break'
  | 'continue'
  | 'while'
  | 'once'
  | 'switch'
  | 'arrow';

export type Token =
  | { readonly kind: 'identifier'; readonly value: string; readonly range: SourceRange }
  | {
      readonly kind: 'number';
      readonly value: number;
      readonly isInteger: boolean;
      readonly int: bigint | null;
      readonly range: SourceRange;
    }
  | { readonly kind: 'string'; readonly value: string; readonly range: SourceRange }
  | { readonly kind: 'bool'; readonly value: boolean; readonly range: SourceRange }
  | { readonly kind: 'color'; readonly value: number; readonly range: SourceRange }
  | { readonly kind: 'type_keyword'; readonly value: TypeKeywordName; readonly range: SourceRange }
  | { readonly kind: SimpleTokenKind; readonly range: SourceRange };

export type TokenKind = Token['kind'];

export interface LexLimits {
  readonly sourceCharacters: number;
  readonly tokens: number;
}

export const DEFAULT_LEX_LIMITS: LexLimits = {
  sourceCharacters: 500_000,
  tokens: 50_000,
};

export interface LexResult {
  readonly tokens: Token[];
  readonly diagnostics: Diagnostic[];
}

// Starter templates for new Pine scripts (indicator, strategy, library) and script name checks
// matching `@md/protocol/pine`'s `ScriptName` and DegenView's `commands::name_problem`.
import { MAX_SCRIPT_NAME_LENGTH, ScriptName, type ScriptType } from '@md/protocol/pine';
import { en, type Messages } from '../../i18n/en.ts';

/** Escapes a script title for placement inside a Pine double-quoted string literal. */
function escapePineString(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

/** A short, valid Pine v6 starter source for `kind` titled `name`. */
export function scriptTemplate(kind: ScriptType, name: string): string {
  const title = escapePineString(name.trim() || 'Untitled');
  switch (kind) {
    case 'indicator':
      return [
        '//@version=6',
        `indicator("${title}", overlay = true)`,
        'plot(close, "Close")',
        '',
      ].join('\n');
    case 'strategy':
      return [
        '//@version=6',
        `strategy("${title}", overlay = true)`,
        'fast = ta.ema(close, 9)',
        'slow = ta.ema(close, 21)',
        'if ta.crossover(fast, slow)',
        '    strategy.entry("Long", strategy.long)',
        'if ta.crossunder(fast, slow)',
        '    strategy.close("Long")',
        'plot(fast, "Fast")',
        'plot(slow, "Slow")',
        '',
      ].join('\n');
    case 'library':
      return [
        '//@version=6',
        `library("${title}")`,
        '',
        'export double(float x) =>',
        '    x * 2',
        '',
      ].join('\n');
  }
}

/** Human-readable label for a script kind. */
export function scriptKindLabel(kind: ScriptType, m: Messages = en): string {
  return m.pineEditor.kinds[kind];
}

export type NameValidation =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string };

/**
 * Validates `raw` as a script name against `@md/protocol/pine`'s `ScriptName` and checks for
 * case-insensitive collisions with existing scripts (ignoring `renamingId`, if renaming).
 */
export function validateScriptName(
  raw: string,
  existing: readonly { readonly id: string; readonly name: string }[],
  renamingId?: string,
  m: Messages = en,
): NameValidation {
  const v = m.pineEditor.dialogs.nameValidation;
  const parsed = ScriptName.safeParse(raw);
  if (!parsed.success) {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return { ok: false, message: v.empty };
    if (trimmed.length > MAX_SCRIPT_NAME_LENGTH) {
      return { ok: false, message: v.tooLong };
    }
    return { ok: false, message: v.controlChars };
  }
  const clean = parsed.data;
  const lower = clean.toLowerCase();
  const duplicate = existing.some(
    (item) => item.id !== renamingId && item.name.toLowerCase() === lower,
  );
  if (duplicate) {
    return { ok: false, message: v.duplicate };
  }
  return { ok: true, value: clean };
}

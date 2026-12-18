// Test helpers for PT-08a: real PineTS exceptions, library sources, and DegenView's fixtures.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { BuiltinCatalog, CompileResult, LibrarySource } from '@md/protocol/pine';
import { type IImportResolver, Indicator } from 'pinets';

/** A `LibrarySource` over a path → source record, as the fixtures' `libraries` give them. */
export function librariesOf(sources: Readonly<Record<string, string>>): LibrarySource {
  return {
    source: async (path) => (Object.hasOwn(sources, path) ? (sources[path] ?? null) : null),
  };
}

/**
 * What PineTS throws for `source` (`resolveImports` with `libraries`, then `prepare`), never
 * through the adapter, so a test of the error table sees PineTS's own exception.
 */
export async function thrownBy(
  source: string,
  libraries: Readonly<Record<string, string>> | null = {},
): Promise<unknown> {
  const resolver: IImportResolver | null =
    libraries === null
      ? null
      : {
          resolve: async (path: string) =>
            Object.hasOwn(libraries, path) ? (libraries[path] ?? null) : null,
          configure: () => {},
        };
  try {
    const indicator = new Indicator(source);
    await indicator.resolveImports(resolver);
    indicator.prepare();
  } catch (thrown) {
    return thrown;
  }
  throw new Error(`PineTS compiled the source: ${source}`);
}

interface FixtureCall {
  readonly op: string;
  readonly request: Readonly<Record<string, unknown>>;
  readonly response: unknown;
}

const API_DIR = resolve(import.meta.dirname, '../../../../../protocol/test/fixtures/pine/api');

function calls(file: string): readonly FixtureCall[] {
  const parsed = JSON.parse(readFileSync(resolve(API_DIR, file), 'utf8')) as {
    calls: FixtureCall[];
  };
  return parsed.calls;
}

/** `program.json`'s `compile` exchanges, in order: the strategy `S`, then `Broken`. */
export function compileExchanges(): readonly {
  readonly source: string;
  readonly libraries: Readonly<Record<string, string>>;
  readonly response: CompileResult;
}[] {
  return calls('program.json')
    .filter((call) => call.op === 'compile')
    .map((call) => ({
      source: call.request.source as string,
      libraries: call.request.libraries as Record<string, string>,
      response: call.response as CompileResult,
    }));
}

/** `program.json`'s `input_activity` exchange. */
export function activityExchange(): {
  readonly source: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly active: Readonly<Record<string, boolean>>;
} {
  const call = calls('program.json').find((entry) => entry.op === 'input_activity');
  if (call === undefined) throw new Error('program.json has no input_activity call');
  return {
    source: call.request.source as string,
    values: call.request.values as Record<string, unknown>,
    active: (call.response as { active: Record<string, boolean> }).active,
  };
}

/** `program.json`'s `catalog` answer: DegenView's catalog. */
export function degenViewCatalog(): BuiltinCatalog {
  const call = calls('program.json').find((entry) => entry.op === 'catalog');
  if (call === undefined) throw new Error('program.json has no catalog call');
  return call.response as BuiltinCatalog;
}

/** `session.json`'s `instance_create`: its source and the declaration DegenView answered. */
export function sessionInstance(): {
  readonly source: string;
  readonly declaration: CompileResult['declaration'];
} {
  const call = calls('session.json').find((entry) => entry.op === 'instance_create');
  if (call === undefined) throw new Error('session.json has no instance_create call');
  return {
    source: call.request.source as string,
    declaration: (call.response as { declaration: CompileResult['declaration'] }).declaration,
  };
}

// Ported from DegenView src/model/pine/{script.rs,script_name.rs} (GPL-3.0-only).
// The user's saved scripts: indicators, strategies and libraries, and their REST routes.
import { z } from 'zod';
import { EntityId, EpochMs, Revision } from '../base/index.ts';
import { defineRoutes } from '../route/index.ts';
import { ScriptType } from './program.ts';
import { PineSource } from './source.ts';

/**
 * DegenView's `script_name::MAX_NAME_BYTES`, the longest script name. Counted here in UTF-16 code
 * units: names are no longer file names, so the byte rule became a length.
 */
export const MAX_SCRIPT_NAME_LENGTH = 250;

/**
 * A script's name as stored (`script_name::validate`): trimmed, not empty, no control characters.
 * A library is imported by its name (`import user/Name/1`), so the server keeps library names
 * importable.
 */
export const ScriptName = z
  .string()
  .trim()
  .min(1, 'Enter a name for the script.')
  .max(
    MAX_SCRIPT_NAME_LENGTH,
    `Script names must be ${MAX_SCRIPT_NAME_LENGTH} characters or fewer.`,
  )
  .regex(/^\P{Cc}*$/u, 'Script names cannot contain control characters.');
export type ScriptName = z.infer<typeof ScriptName>;

const SummaryFields = z.object({
  /** `LocalScript::id`: assigned by the server, stable across renames. */
  id: EntityId,
  /** `LocalScript::name`. */
  name: ScriptName,
  /**
   * `LocalScript::script_type`: the declaration's (`indicator()`, `strategy()`, `library()`),
   * set by the server from the last compile of `source`.
   */
  kind: ScriptType,
  /** `LocalScript::created_at_ms`. */
  createdAt: EpochMs,
  /** `LocalScript::modified_at_ms`: the last change of name or source. */
  updatedAt: EpochMs,
  /** Ours: the document revision a write must send back (DegenView keeps revision ids instead). */
  revision: Revision,
});

/** A script in the library list, without its source. */
export const ScriptSummary = SummaryFields;
export type ScriptSummary = z.infer<typeof ScriptSummary>;

/** A saved script (DegenView's `LocalScript`). */
export const Script = SummaryFields.extend({
  /** `LocalScript::source`: the saved text (drafts stay in the editor). */
  source: PineSource,
});
export type Script = z.infer<typeof Script>;

const ScriptParams = z.object({
  /** `LocalScript::id`. */
  id: EntityId,
});

/** `GET /scripts`: every script, by name. */
export const ScriptList = z.object({
  /** Ours: every script of the library. */
  scripts: z.array(ScriptSummary),
});
export type ScriptList = z.infer<typeof ScriptList>;

/** `POST /scripts`: a new script; the server compiles it for its `kind`. */
export const CreateScriptBody = z.object({
  /** `LocalScript::name`. */
  name: ScriptName,
  /** `LocalScript::source`. */
  source: PineSource,
});
export type CreateScriptBody = z.infer<typeof CreateScriptBody>;

/** `PATCH /scripts/:id`: a rename, a new source, or both, against the revision that was read. */
export const UpdateScriptBody = z
  .object({
    /** Ours: the revision the change was made on; another one is a `409 revision_conflict`. */
    revision: Revision,
    /** `LocalScript::name`; absent keeps it. */
    name: ScriptName.optional(),
    /** `LocalScript::source`; absent keeps it. */
    source: PineSource.optional(),
  })
  .refine((body) => body.name !== undefined || body.source !== undefined, {
    message: 'Change the name, the source, or both.',
  });
export type UpdateScriptBody = z.infer<typeof UpdateScriptBody>;

/** `POST /scripts/:id/duplicate`: a copy of the script's saved source. */
export const DuplicateScriptBody = z.object({
  /** `LocalScript::name` of the copy; absent lets the server name it after the original. */
  name: ScriptName.optional(),
});
export type DuplicateScriptBody = z.infer<typeof DuplicateScriptBody>;

/** The script library's REST routes. */
export const routes = defineRoutes({
  list: { method: 'GET', path: '/scripts', response: ScriptList },
  get: { method: 'GET', path: '/scripts/:id', params: ScriptParams, response: Script },
  create: { method: 'POST', path: '/scripts', body: CreateScriptBody, response: Script },
  update: {
    method: 'PATCH',
    path: '/scripts/:id',
    params: ScriptParams,
    body: UpdateScriptBody,
    response: Script,
  },
  delete: { method: 'DELETE', path: '/scripts/:id', params: ScriptParams, response: null },
  duplicate: {
    method: 'POST',
    path: '/scripts/:id/duplicate',
    params: ScriptParams,
    body: DuplicateScriptBody,
    response: Script,
  },
});

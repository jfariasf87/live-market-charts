// Refinements the drawing schemas share. Not part of the public subpath.
import type { z } from 'zod';

/** Issues for every drawing id of `ids` that appears more than once, at `path` of its index. */
export function refuseRepeatedDrawingIds(
  ids: readonly string[],
  ctx: z.RefinementCtx,
  path: (index: number) => PropertyKey[],
): void {
  const seen = new Set<string>();
  ids.forEach((id, index) => {
    if (seen.has(id)) {
      ctx.addIssue({ code: 'custom', path: path(index), message: `Drawing ${id} is repeated.` });
    }
    seen.add(id);
  });
}

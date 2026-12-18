// Ported from DegenView src/pine_studio/editor/diff.rs (GPL-3.0-only).
// Saved-versus-draft text comparison: normalizes CRLF to LF for editor comparisons, tracks exact
// dirty state, and computes line-level change counts (+added, -removed) and hunks.

export const CHANGE_KINDS = ['added', 'deleted', 'modified'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** One contiguous changed block between saved and current text (0-based half-open line ranges). */
export interface DiffHunk {
  readonly kind: ChangeKind;
  readonly oldStart: number;
  readonly oldEnd: number;
  readonly newStart: number;
  readonly newEnd: number;
  readonly oldText: string;
  readonly newText: string;
}

/** Comparison of a script's saved text and its current draft. */
export interface DiffSummary {
  readonly clean: boolean;
  readonly added: number;
  readonly removed: number;
  readonly hunks: readonly DiffHunk[];
}

/** Folds CRLF and lone CR into LF so CodeMirror's LF document matches saved text consistently. */
export function normalizeLf(text: string): string {
  return text.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
}

/** Whether `draft` differs from `saved` (after normalizing line endings to LF). */
export function isDraftDirty(saved: string, draft: string): boolean {
  return normalizeLf(saved) !== normalizeLf(draft);
}

/** Splits `text` keeping trailing `\n` on each line, matching Rust's `split_inclusive('\n')`. */
function splitLinesInclusive(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) {
    lines.push(text.slice(start));
  }
  return lines;
}

/** Guard against quadratic DP on very large files; falls back to one coarse modified hunk. */
const MAX_DP_CELLS = 4_000_000;

/**
 * Computes line hunks and added/removed line counts between `saved` and `current`.
 * Identical texts return `{ clean: true, added: 0, removed: 0, hunks: [] }`.
 */
export function computeDiff(saved: string, current: string): DiffSummary {
  if (saved === current) {
    return { clean: true, added: 0, removed: 0, hunks: [] };
  }
  const oldLines = splitLinesInclusive(saved);
  const newLines = splitLinesInclusive(current);

  // Trim shared prefix and suffix before running LCS so typical single-line edits are O(n).
  let prefix = 0;
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) {
    prefix += 1;
  }

  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }

  const oldMid = oldLines.slice(prefix, oldEnd);
  const newMid = newLines.slice(prefix, newEnd);
  const m = oldMid.length;
  const n = newMid.length;

  const hunks: DiffHunk[] = [];
  const pushHunk = (oStart: number, oEnd: number, nStart: number, nEnd: number): void => {
    const oLen = oEnd - oStart;
    const nLen = nEnd - nStart;
    if (oLen === 0 && nLen === 0) return;
    const kind: ChangeKind = oLen === 0 ? 'added' : nLen === 0 ? 'deleted' : 'modified';
    hunks.push({
      kind,
      oldStart: oStart,
      oldEnd: oEnd,
      newStart: nStart,
      newEnd: nEnd,
      oldText: oldLines.slice(oStart, oEnd).join(''),
      newText: newLines.slice(nStart, nEnd).join(''),
    });
  };

  if (m === 0 || n === 0 || m * n > MAX_DP_CELLS) {
    pushHunk(prefix, oldEnd, prefix, newEnd);
  } else {
    // Classic reverse LCS table over the trimmed middle slice.
    const width = n + 1;
    const dp = new Int32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i -= 1) {
      const rowOffset = i * width;
      const nextRowOffset = (i + 1) * width;
      const oldLine = oldMid[i];
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldLine === newMid[j]) {
          dp[rowOffset + j] = (dp[nextRowOffset + j + 1] ?? 0) + 1;
        } else {
          const down = dp[nextRowOffset + j] ?? 0;
          const right = dp[rowOffset + j + 1] ?? 0;
          dp[rowOffset + j] = Math.max(down, right);
        }
      }
    }

    let i = 0;
    let j = 0;
    let hunkOldStart = -1;
    let hunkNewStart = -1;

    const flushHunk = (oCur: number, nCur: number): void => {
      if (hunkOldStart !== -1) {
        pushHunk(prefix + hunkOldStart, prefix + oCur, prefix + hunkNewStart, prefix + nCur);
        hunkOldStart = -1;
        hunkNewStart = -1;
      }
    };

    while (i < m || j < n) {
      if (i < m && j < n && oldMid[i] === newMid[j]) {
        flushHunk(i, j);
        i += 1;
        j += 1;
      } else {
        if (hunkOldStart === -1) {
          hunkOldStart = i;
          hunkNewStart = j;
        }
        if (i < m && (j === n || (dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + j + 1] ?? 0))) {
          i += 1;
        } else {
          j += 1;
        }
      }
    }
    flushHunk(m, n);
  }

  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    added += hunk.newEnd - hunk.newStart;
    removed += hunk.oldEnd - hunk.oldStart;
  }

  return { clean: hunks.length === 0, added, removed, hunks };
}

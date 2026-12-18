// Ported from DegenView src/pine_studio/editor/diff.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { computeDiff, isDraftDirty, normalizeLf } from './diff.ts';

describe('editor diff', () => {
  it('identical_text_has_no_hunks', () => {
    expect(computeDiff('a\nb\n', 'a\nb\n').clean).toBe(true);
    expect(computeDiff('', '').clean).toBe(true);
  });

  it('one_added_line', () => {
    const diff = computeDiff('a\nc\n', 'a\nb\nc\n');
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({
      kind: 'added',
      oldStart: 1,
      oldEnd: 1,
      newStart: 1,
      newEnd: 2,
      oldText: '',
      newText: 'b\n',
    });
  });

  it('contiguous_added_lines_are_one_hunk', () => {
    const diff = computeDiff('a\nz\n', 'a\nx\ny\nw\nz\n');
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({
      kind: 'added',
      newStart: 1,
      newEnd: 4,
      newText: 'x\ny\nw\n',
    });
  });

  it('deleted_lines_sit_at_a_boundary_with_no_current_lines', () => {
    const first = computeDiff('a\nb\nc\n', 'a\nc\n');
    expect(first.hunks).toHaveLength(1);
    expect(first.hunks[0]).toMatchObject({
      kind: 'deleted',
      oldStart: 1,
      oldEnd: 2,
      newStart: 1,
      newEnd: 1,
      oldText: 'b\n',
    });

    const second = computeDiff('a\nb\nc\nd\n', 'a\nd\n');
    expect(second.hunks).toHaveLength(1);
    expect(second.hunks[0]).toMatchObject({
      kind: 'deleted',
      oldStart: 1,
      oldEnd: 3,
      newStart: 1,
      newEnd: 1,
      oldText: 'b\nc\n',
    });
  });

  it('a_changed_line_is_modified_not_added_and_deleted', () => {
    const diff = computeDiff('length = input.int(14)\n', 'length = input.int(21)\n');
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({
      kind: 'modified',
      oldStart: 0,
      oldEnd: 1,
      newStart: 0,
      newEnd: 1,
      oldText: 'length = input.int(14)\n',
      newText: 'length = input.int(21)\n',
    });
  });

  it('three_lines_replaced_by_one_is_one_modified_hunk', () => {
    const diff = computeDiff('a\nb\nc\nd\ne\n', 'a\nX\ne\n');
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({
      kind: 'modified',
      oldStart: 1,
      oldEnd: 4,
      newStart: 1,
      newEnd: 2,
    });
  });

  it('insertion_at_the_top_is_one_added_line_not_a_shifted_file', () => {
    const diff = computeDiff('A\nB\nC\nD\n', 'X\nA\nB\nC\nD\n');
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]).toMatchObject({
      kind: 'added',
      oldStart: 0,
      oldEnd: 0,
      newStart: 0,
      newEnd: 1,
    });
  });

  it('separate_changes_are_separate_hunks_in_order', () => {
    const diff = computeDiff('a\nb\nc\nd\ne\nf\n', 'a\nB\nc\nd\nf\nz\n');
    expect(diff.hunks.map((h) => h.kind)).toEqual(['modified', 'deleted', 'added']);
  });

  it('counts_come_from_the_hunks', () => {
    const diff = computeDiff('a\nb\nc\nd\n', 'a\nX\nY\nd\ne\n');
    expect(diff.added).toBe(3);
    expect(diff.removed).toBe(2);
    expect(diff.clean).toBe(false);
  });

  it('a_line_edited_then_restored_is_no_longer_changed', () => {
    expect(computeDiff('a\nb\n', 'a\nb\n').clean).toBe(true);
    const edited = 'a\nbb\n';
    expect(computeDiff('a\nb\n', edited).clean).toBe(false);
    expect(computeDiff('a\nb\n', edited.replace('bb', 'b')).clean).toBe(true);
  });

  it('normalizes CRLF and CR when checking draft dirtiness', () => {
    expect(normalizeLf('a\r\nb\rc')).toBe('a\nb\nc');
    expect(isDraftDirty('a\r\nb\r\n', 'a\nb\n')).toBe(false);
    expect(isDraftDirty('a\nb\n', 'a\nc\n')).toBe(true);
  });
});

// Ported from DegenView src/pine_studio/editor/edit_ops.rs (GPL-3.0-only).
import { describe, expect, it } from 'vitest';
import { INDENT_WIDTH, indentFor } from './index.ts';

describe('indentFor', () => {
  it('returns 0 for line 1 and keeps existing indent after plain statements', () => {
    expect(indentFor('x = 1', 1)).toBe(0);
    expect(indentFor('x = 1\n', 2)).toBe(0);
    expect(indentFor('    x = 1\n', 2)).toBe(INDENT_WIDTH);
  });

  it('indents by 4 spaces after if, for, while, switch, once and expression blocks', () => {
    expect(indentFor('if close > open\n', 2)).toBe(4);
    expect(indentFor('    if close > open\n', 2)).toBe(8);
    expect(indentFor('for i = 0 to 3\n', 2)).toBe(4);
    expect(indentFor('for item in items\n', 2)).toBe(4);
    expect(indentFor('while count < 10\n', 2)).toBe(4);
    expect(indentFor('switch mode\n', 2)).toBe(4);
    expect(indentFor('once bar_index > 0\n', 2)).toBe(4);
    expect(indentFor('y = if a\n', 2)).toBe(4);
    expect(indentFor('y := switch mode\n', 2)).toBe(4);
  });

  it('indents after => function headers and type/enum blocks, but not single-line =>', () => {
    expect(indentFor('f(x) =>\n', 2)).toBe(4);
    expect(indentFor('f(x) => // body below\n', 2)).toBe(4);
    expect(indentFor('export f(x) =>\n', 2)).toBe(4);
    expect(indentFor('method shift(Point this, float dx) =>\n', 2)).toBe(4);
    expect(indentFor('f(x) => x + 1\n', 2)).toBe(0);

    expect(indentFor('type Point\n', 2)).toBe(4);
    expect(indentFor('export type Point\n', 2)).toBe(4);
    expect(indentFor('enum Side\n', 2)).toBe(4);
  });

  it('handles operator and delimiter continuation lines and aligns closers', () => {
    expect(indentFor('a = 1 +\n', 2)).toBe(4);
    expect(indentFor('a = 1 +\n    2 +\n', 3)).toBe(4);
    expect(indentFor('a = 1 +\n    2\n', 3)).toBe(0);

    expect(indentFor('plot(close,\n', 2)).toBe(4);
    expect(indentFor('    plot(close,\n', 2)).toBe(8);
    expect(indentFor('    plot(close,\n        title = "x"\n)', 3)).toBe(4);
    expect(indentFor('arr = [\n    1,\n]', 3)).toBe(0);
  });

  it('dedents after a block (else, nested if/else, break/continue, blank line, closed block)', () => {
    expect(indentFor('if a\n    x = 1\nelse', 3)).toBe(0);
    expect(indentFor('if a\n    x = 1\nelse\n', 4)).toBe(4);
    expect(indentFor('if a\n    if b\n        x = 1\n    else', 4)).toBe(4);
    expect(indentFor('if a\n    if b\n        x = 1\n    else\n        y = 2\nelse', 6)).toBe(0);
    expect(indentFor('if a\n    x = 1\nelse if b\n    y = 2\nelse', 5)).toBe(0);

    expect(indentFor('for i = 0 to 10\n    if i == 5\n        break\n', 4)).toBe(4);
    expect(indentFor('for i = 0 to 10\n    if i == 5\n        continue\n', 4)).toBe(4);

    // A line emptied of its indentation leaves the block.
    expect(indentFor('if cond\n    x = 1\n\n', 4)).toBe(0);
    expect(indentFor('type Point\n    float x\n    float y\n\n', 5)).toBe(0);

    // Once a line has dedented back to 0, subsequent lines stay at 0.
    expect(indentFor('if cond\n    x = 1\ny = 2\n', 4)).toBe(0);
  });

  it('keeps a blank line indentation, so Return twice stays in the block', () => {
    expect(indentFor('if cond\n    x = 1\n    \n', 4)).toBe(4);
    expect(indentFor('if a\n    if b\n        x = 1\n    \n', 5)).toBe(4);
    expect(indentFor('if cond\n    \n', 3)).toBe(4);
  });

  it('puts an else under the if its indentation says it belongs to', () => {
    // Typed at the outer `if`'s level, it stays with the outer `if`.
    expect(indentFor('if a\n    if b\n        y = 1\nelse', 4)).toBe(0);
    // Typed deeper than every open `if` (Return keeps the body's indentation), the innermost.
    expect(indentFor('if a\n    if b\n        y = 1\n        else', 4)).toBe(4);
    // Left of every open `if`, the outermost one.
    expect(indentFor('for i = 0 to 3\n    if b\n        if c\n            y = 1\nelse', 5)).toBe(4);
    // With no `if` to belong to, it stays where it is.
    expect(indentFor('x = 1\n    else', 2)).toBe(4);
  });

  it('indents the body of a block whose header runs over several lines', () => {
    expect(indentFor('if a and\n    b\n', 3)).toBe(4);
    expect(indentFor('    while a or\n        b\n', 3)).toBe(8);
    expect(indentFor('x = if a and\n    b\n', 3)).toBe(4);
    // A comment line inside the continuation does not end it.
    expect(indentFor('a = 1 +\n    // two\n    2\n', 4)).toBe(0);
  });

  it('handles CRLF sources and emoji inside strings before blocks', () => {
    expect(indentFor('s = "😀("\r\nif true\r\n', 3)).toBe(4);
    expect(indentFor('plot("😀",\r\n    close\r\n)', 3)).toBe(0);
  });
});

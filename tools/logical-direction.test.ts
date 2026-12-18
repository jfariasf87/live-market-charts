import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findViolations, loadDirectionSources, scanDirections } from './logical-direction.ts';

describe('logical direction', () => {
  it('uses logical directions in every web app', () => {
    const files = loadDirectionSources(resolve(import.meta.dirname, '..'));
    expect(files.some(({ path }) => path.startsWith('apps/web/src/'))).toBe(true);
    expect(findViolations(files).map(({ path, line, text }) => `${path}:${line} ${text}`)).toEqual(
      [],
    );
  });

  it.each([
    'ml-2',
    '-mr-px',
    'pl-3',
    'pr-2',
    'left-0',
    'right-1/2',
    'text-left',
    'text-right',
    'border-l',
    'border-r-2',
    'rounded-l-md',
    'rounded-r-md',
    'float-left',
    'float-right',
    'right-[var(--width)]',
    '[padding-left:1rem]',
  ])('flags %s inside a variant with its file and line', (token) => {
    const path = 'apps/web/src/Demo.tsx';
    expect(scanDirections({ path, text: `// test\n<div className="sm:${token}" />;` })).toEqual([
      { path, line: 2, text: token },
    ]);
  });

  it('flags physical stylesheet and inline style declarations', () => {
    const css = 'apps/web/src/demo.css';
    expect(
      scanDirections({
        path: css,
        text: '.demo {\nmargin-left: 1px; border-right: 1px solid;\ntext-align: right;\nleft: 0;\n}',
      }),
    ).toEqual([
      { path: css, line: 2, text: 'margin-left' },
      { path: css, line: 2, text: 'border-right' },
      { path: css, line: 3, text: 'text-align' },
      { path: css, line: 4, text: 'left' },
    ]);
    const jsx = 'apps/web/src/Demo.tsx';
    expect(
      scanDirections({
        path: jsx,
        text: '<div style={{ right: 1, paddingLeft: 2 }} />;\nnode.style.marginRight = "1px";',
      }),
    ).toEqual([
      { path: jsx, line: 1, text: 'right' },
      { path: jsx, line: 1, text: 'padding-left' },
      { path: jsx, line: 2, text: 'marginRight' },
    ]);
  });

  it('allows logical utilities, geometry outside styles, and comments', () => {
    expect(
      scanDirections({
        path: 'apps/web/src/Demo.tsx',
        text: '// ml-1\nconst p = { left: 1 };\nconst view = <div className="ms-2 end-0 text-end border-s rounded-e float-start" />;',
      }),
    ).toEqual([]);
  });

  it('reports unused exceptions', () => {
    expect(
      findViolations([], [{ path: 'demo.tsx', text: 'left', reason: 'Chart coordinate' }]),
    ).toEqual([{ path: 'demo.tsx', line: 0, text: 'Unused exception: Chart coordinate' }]);
  });
});

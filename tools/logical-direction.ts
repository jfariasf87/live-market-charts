// Checks both browser apps for physical CSS direction in Tailwind classes and styles.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { type SourceFile, WEB_SOURCES } from './visible-text.ts';

interface Finding {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

interface Exception {
  readonly path: string;
  readonly text: string;
  readonly reason: string;
}

const CHART = 'apps/web/src/features';

export const EXCEPTIONS: readonly Exception[] = [
  { path: `${CHART}/alerts/chart.tsx`, text: 'left', reason: 'Chart pointer x coordinate' },
  {
    path: `${CHART}/chart/ScaleCorner.tsx`,
    text: 'left',
    reason: 'Price scale button x coordinate',
  },
  { path: `${CHART}/chart/ZoneCorner.tsx`, text: 'left', reason: 'Time axis button x coordinate' },
  {
    path: `${CHART}/drawing-ui/DrawingMenu.tsx`,
    text: 'left',
    reason: 'Chart pointer x coordinate',
  },
  {
    path: `${CHART}/drawing-ui/FavoritesBar.tsx`,
    text: 'left',
    reason: 'Saved chart x coordinate',
  },
  {
    path: `${CHART}/drawing-ui/FloatingToolbar.tsx`,
    text: 'left',
    reason: 'Drawing bounds x coordinate',
  },
  {
    path: `${CHART}/drawing-ui/TextEditor.tsx`,
    text: 'left',
    reason: 'Drawing text box x coordinate',
  },
  { path: `${CHART}/portfolio/sections.tsx`, text: 'left', reason: 'Signed P&L plot x coordinate' },
];

const CSS_PROPERTY =
  /^(?:left|right|(?:margin|padding|scroll-margin|scroll-padding|border|inset)-(?:left|right)(?:-[\w-]+)?|border-(?:top|bottom)-(?:left|right)-radius)$/;
const CSS_VALUE_PROPERTY =
  /^(?:text-align(?:-last)?|float|clear|transform-origin|background-position)$/;
const PHYSICAL_VALUE = /\b(?:left|right)\b/;
const CLASS =
  /(?:^|(?<=[\s:'"`]))!?(?:-?(?:ml|mr|pl|pr|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-[\w./%-]+|(?:-?(?:left|right)-(?:\d[\w./%]*|px|auto|full)|(?:border|rounded)-(?:l|r|tl|tr|bl|br)(?:-[\w./%-]+)?|(?:text|float|clear|origin)-(?:left|right)(?:-(?:top|bottom))?))!?(?=$|[\s'"`])/g;
const ARBITRARY_CLASS =
  /(?:^|(?<=[\s:'"`]))!?-?(?:left|right|ml|mr|pl|pr|border-[lr]|rounded-[lr])-\[[^\s]+?\]!?((?=$|[\s'"`]))/g;
const ARBITRARY_PROPERTY = /\[([a-z-]+):([^\]\s]+)\]/g;

function physicalCss(property: string, value: string): boolean {
  return (
    CSS_PROPERTY.test(property) || (CSS_VALUE_PROPERTY.test(property) && PHYSICAL_VALUE.test(value))
  );
}

function kebabCase(property: string): string {
  return property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

export function scanDirections(file: SourceFile): Finding[] {
  const findings: Finding[] = [];
  const add = (offset: number, text: string) =>
    findings.push({ path: file.path, line: file.text.slice(0, offset).split('\n').length, text });

  const uncommented = file.text.replace(/\/\*[\s\S]*?\*\/|^[ \t]*\/\/[^\n]*/gm, (comment) =>
    comment.replace(/[^\n]/g, ' '),
  );
  for (const match of [...uncommented.matchAll(CLASS), ...uncommented.matchAll(ARBITRARY_CLASS)]) {
    add(match.index, match[0]);
  }
  if (file.path.endsWith('.css')) {
    for (const match of uncommented.matchAll(/(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gim)) {
      const [, property = '', value = ''] = match;
      if (physicalCss(property, value)) add(match.index + match[0].indexOf(property), property);
    }
    return findings;
  }

  for (const match of uncommented.matchAll(ARBITRARY_PROPERTY)) {
    const [, property = '', value = ''] = match;
    if (physicalCss(property, value)) add(match.index, match[0]);
  }
  for (const match of uncommented.matchAll(/\bstyle\s*=\s*\{\s*\{([\s\S]*?)\}\s*\}/g)) {
    const style = match[1] ?? '';
    const offset = match.index + match[0].indexOf(style);
    for (const declaration of style.matchAll(/(?:^|,)\s*['"]?([\w-]+)['"]?\s*:\s*([^,]+)/g)) {
      const [, key = '', value = ''] = declaration;
      const property = kebabCase(key);
      if ((property === 'left' || property === 'right') && physicalCss(property, value)) {
        add(offset + declaration.index + declaration[0].indexOf(key), property);
      }
    }
  }
  for (const match of uncommented.matchAll(/\b([a-z]+[A-Z][\w]+)['"]?\s*:\s*([^,\n}]+)/g)) {
    const [, key = '', value = ''] = match;
    const property = kebabCase(key);
    if (physicalCss(property, value)) add(match.index, property);
  }
  for (const match of uncommented.matchAll(/\.style\.([a-zA-Z]+)\s*=/g)) {
    const key = match[1] ?? '';
    if (CSS_PROPERTY.test(kebabCase(key))) add(match.index, key);
  }
  return findings.sort((a, b) => a.line - b.line);
}

export function findViolations(
  files: readonly SourceFile[],
  exceptions: readonly Exception[] = EXCEPTIONS,
): Finding[] {
  const used = new Set<Exception>();
  const violations = files.flatMap((file) =>
    scanDirections(file).filter((finding) => {
      const exception = exceptions.find(
        ({ path, text }) => path === finding.path && text === finding.text,
      );
      if (exception === undefined) return true;
      used.add(exception);
      return false;
    }),
  );
  for (const exception of exceptions) {
    if (!used.has(exception)) {
      violations.push({
        path: exception.path,
        line: 0,
        text: `Unused exception: ${exception.reason}`,
      });
    }
  }
  return violations;
}

function sourcePaths(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : sourcePaths(path);
    return /\.(?:tsx?|css)$/.test(entry.name) &&
      !/\.(?:test|spec)\.|^testing\.|^test-setup\./.test(entry.name)
      ? [path]
      : [];
  });
}

export function loadDirectionSources(root: string): SourceFile[] {
  return WEB_SOURCES.flatMap((dir) => sourcePaths(join(root, dir)))
    .sort()
    .map((path) => ({
      path: relative(root, path).split(sep).join('/'),
      text: readFileSync(path, 'utf8'),
    }));
}

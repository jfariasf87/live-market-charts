// Ported from DegenView src/model/editor_theme/builtin.rs (`dark_syntax`, `light_syntax`) (GPL-3.0-only).
// CodeMirror 6 themes for the Pine editor: dark, light and VHS palettes using ONLY
// `.cm-pine-<role>` classes for syntax tokens (never `defaultHighlightStyle`)
// and the app's own CSS variables for surfaces and floating completion popups. VHS's syntax is the
// tape's: cream ink, its yellow and red, ambers, a rose and a sage, never blue.
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import type { ResolvedTheme } from '../../app/theme.ts';

const DARK_ROLES: Readonly<Record<string, string>> = {
  '.cm-pine-default': '#EBEBF0',
  '.cm-pine-user_variable': '#EBEBF0',
  '.cm-pine-parameter': '#EBEBF0',
  '.cm-pine-user_function': '#EBEBF0',
  '.cm-pine-punctuation': '#EBEBF0',
  '.cm-pine-comment': '#98989D',
  '.cm-pine-string': '#6AAB73',
  '.cm-pine-escape': '#6AAB73',
  '.cm-pine-number': '#FF9F0A',
  '.cm-pine-literal': '#63E6E2',
  '.cm-pine-builtin_constant': '#63E6E2',
  '.cm-pine-builtin_variable': '#30D158',
  '.cm-pine-namespace': '#40C8E0',
  '.cm-pine-builtin_function': '#0A84FF',
  '.cm-pine-keyword': '#BF5AF2',
  '.cm-pine-control_keyword': '#BF5AF2',
  '.cm-pine-type': '#5E5CE6',
  '.cm-pine-operator': '#8E8E93',
  '.cm-pine-directive': '#AC8E68',
  '.cm-pine-color_literal': '#FF375F',
};

const LIGHT_ROLES: Readonly<Record<string, string>> = {
  '.cm-pine-default': '#1D1D1F',
  '.cm-pine-user_variable': '#1D1D1F',
  '.cm-pine-parameter': '#1D1D1F',
  '.cm-pine-user_function': '#1D1D1F',
  '.cm-pine-punctuation': '#1D1D1F',
  '.cm-pine-comment': '#6E6E73',
  '.cm-pine-string': '#FF3B30',
  '.cm-pine-escape': '#FF3B30',
  '.cm-pine-number': '#E88000',
  '.cm-pine-literal': '#00A8A0',
  '.cm-pine-builtin_constant': '#00A8A0',
  '.cm-pine-builtin_variable': '#28A745',
  '.cm-pine-namespace': '#30B0C7',
  '.cm-pine-builtin_function': '#007AFF',
  '.cm-pine-keyword': '#AF52DE',
  '.cm-pine-control_keyword': '#AF52DE',
  '.cm-pine-type': '#5856D6',
  '.cm-pine-operator': '#8E8E93',
  '.cm-pine-directive': '#A2845E',
  '.cm-pine-color_literal': '#FF2D55',
};

/** The tape's syntax: warm, never blue, and readable under its scanlines (`styles/themes.test.ts`). */
const VHS_ROLES: Readonly<Record<string, string>> = {
  '.cm-pine-default': '#F1ECD4',
  '.cm-pine-user_variable': '#F1ECD4',
  '.cm-pine-parameter': '#F1ECD4',
  '.cm-pine-user_function': '#F1ECD4',
  '.cm-pine-punctuation': '#F1ECD4',
  '.cm-pine-comment': '#9C9474',
  '.cm-pine-string': '#B8BB26',
  '.cm-pine-escape': '#B8BB26',
  '.cm-pine-number': '#FE8019',
  '.cm-pine-literal': '#D3869B',
  '.cm-pine-builtin_constant': '#D3869B',
  '.cm-pine-builtin_variable': '#8EC07C',
  '.cm-pine-namespace': '#E0B25A',
  '.cm-pine-builtin_function': '#FADC64',
  '.cm-pine-keyword': '#FF6B4A',
  '.cm-pine-control_keyword': '#FF6B4A',
  '.cm-pine-type': '#F2A36B',
  '.cm-pine-operator': '#A89F80',
  '.cm-pine-directive': '#B89870',
  '.cm-pine-color_literal': '#FF8FA3',
};

const ROLES: Readonly<Record<ResolvedTheme, Readonly<Record<string, string>>>> = {
  dark: DARK_ROLES,
  light: LIGHT_ROLES,
  vhs: VHS_ROLES,
};

/** The colour of each syntax role (`.cm-pine-<role>`) in `theme`. */
export function syntaxColours(theme: ResolvedTheme): Readonly<Record<string, string>> {
  return ROLES[theme];
}

function roleStyles(roles: Readonly<Record<string, string>>): Record<string, { color: string }> {
  const styles: Record<string, { color: string }> = {};
  for (const [selector, color] of Object.entries(roles)) {
    styles[selector] = { color };
  }
  return styles;
}

function buildEditorTheme(theme: ResolvedTheme): Extension {
  const dark = theme !== 'light';
  const roles = ROLES[theme];

  return EditorView.theme(
    {
      '&': {
        height: '100%',
        backgroundColor: 'var(--md-surface)',
        color: 'var(--md-text)',
        fontFamily:
          'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
        fontSize: '13px',
        lineHeight: '20px',
      },
      '&.cm-focused': {
        outline: 'none',
      },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'inherit',
      },
      '.cm-content': {
        padding: '10px 0',
        caretColor: 'var(--md-text)',
      },
      '.cm-line': {
        padding: '0 12px',
      },
      '.cm-gutters': {
        backgroundColor: 'var(--md-background)',
        color: 'var(--md-text-secondary)',
        borderInlineEnd: '1px solid var(--md-separator)',
        userSelect: 'none',
      },
      '.cm-activeLine': {
        backgroundColor: 'var(--md-hover)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'var(--md-hover)',
        color: 'var(--md-text)',
      },
      '.cm-selectionBackground, ::selection': {
        backgroundColor: 'var(--md-selected-tint) !important',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderInlineStartColor: 'var(--md-text)',
      },
      '.cm-lintRange-error': {
        textDecoration: 'underline wavy var(--md-down)',
        backgroundImage: 'none',
      },
      '.cm-lintRange-warning': {
        textDecoration: 'underline wavy var(--md-caution)',
        backgroundImage: 'none',
      },
      '.cm-lint-marker-error': {
        content: '""',
      },
      '.cm-tooltip': {
        backgroundColor: 'var(--md-surface)',
        color: 'var(--md-text)',
        border: '1px solid var(--md-card-border)',
        borderRadius: '8px',
        boxShadow: 'var(--md-shadow)',
      },
      '.cm-tooltip-autocomplete': {
        '& > ul': {
          fontFamily: 'inherit',
          maxHeight: '220px',
        },
        '& > ul > li': {
          padding: '3px 8px',
        },
        '& > ul > li[aria-selected]': {
          backgroundColor: 'var(--md-selected-tint)',
          color: 'var(--md-text)',
        },
      },
      '.cm-completionDetail': {
        color: 'var(--md-text-secondary)',
        fontStyle: 'normal',
        marginInlineStart: '10px',
      },
      ...roleStyles(roles),
    },
    { dark },
  );
}

const THEMES: Readonly<Record<ResolvedTheme, Extension>> = {
  dark: buildEditorTheme('dark'),
  light: buildEditorTheme('light'),
  vhs: buildEditorTheme('vhs'),
};

/** CodeMirror 6 theme extension for the theme the app shows. */
export function pineEditorTheme(theme: ResolvedTheme): Extension {
  return THEMES[theme];
}

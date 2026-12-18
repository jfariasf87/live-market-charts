// The Pine editor's themes: DegenView's dark and light syntax as they were, and VHS's of its own on
// a dark editor (its colours are checked beside the stylesheet's, in `styles/themes.test.ts`).
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { pineEditorTheme, syntaxColours } from './editorTheme.ts';

const darkEditor = (theme: Parameters<typeof pineEditorTheme>[0]) =>
  EditorState.create({ extensions: [pineEditorTheme(theme)] }).facet(EditorView.darkTheme);

describe('the Pine editor’s themes', () => {
  it('keeps DegenView’s dark and light syntax', () => {
    expect(syntaxColours('dark')['.cm-pine-keyword']).toBe('#BF5AF2');
    expect(syntaxColours('dark')['.cm-pine-builtin_function']).toBe('#0A84FF');
    expect(syntaxColours('dark')['.cm-pine-string']).toBe('#6AAB73');
    expect(syntaxColours('light')['.cm-pine-keyword']).toBe('#AF52DE');
    expect(syntaxColours('light')['.cm-pine-builtin_function']).toBe('#007AFF');
    expect(syntaxColours('light')['.cm-pine-default']).toBe('#1D1D1F');
  });

  it('gives VHS a syntax of its own for every role, the tape’s red for keywords', () => {
    const vhs = syntaxColours('vhs');
    expect(Object.keys(vhs).sort()).toEqual(Object.keys(syntaxColours('dark')).sort());
    expect(vhs['.cm-pine-keyword']).toBe('#FF6B4A');
    expect(vhs['.cm-pine-default']).toBe('#F1ECD4');
    expect(vhs).not.toEqual(syntaxColours('dark'));
  });

  it('colours an editor’s code with its theme’s syntax', () => {
    const keywordIn = (theme: Parameters<typeof pineEditorTheme>[0]) => {
      const parent = document.createElement('div');
      document.body.append(parent);
      const state = EditorState.create({ doc: 'if', extensions: [pineEditorTheme(theme)] });
      const view = new EditorView({ state, parent });
      const css = [...document.querySelectorAll('style')].map((each) => each.textContent).join('');
      const colours = [...view.dom.classList].flatMap((name) => {
        const rule = new RegExp(`\\.${name} \\.cm-pine-keyword \\{color: ?([^;}]+)`).exec(css);
        return rule === null ? [] : [rule[1]];
      });
      view.destroy();
      parent.remove();
      return colours;
    };
    expect(keywordIn('vhs')).toEqual(['#FF6B4A']);
    expect(keywordIn('dark')).toEqual(['#BF5AF2']);
    expect(keywordIn('light')).toEqual(['#AF52DE']);
  });

  it('is a dark editor in Dark and VHS, a light one in Light, each its own theme', () => {
    expect(darkEditor('dark')).toBe(true);
    expect(darkEditor('vhs')).toBe(true);
    expect(darkEditor('light')).toBe(false);
    expect(pineEditorTheme('vhs')).not.toBe(pineEditorTheme('dark'));
    expect(pineEditorTheme('vhs')).toBe(pineEditorTheme('vhs'));
  });
});

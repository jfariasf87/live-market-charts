import { describe, expect, it } from 'vitest';
import { routeKey } from '../route/index.ts';
import {
  CreateScriptBody,
  DuplicateScriptBody,
  MAX_SCRIPT_NAME_LENGTH,
  routes,
  Script,
  ScriptList,
  ScriptName,
  ScriptSummary,
  UpdateScriptBody,
} from './index.ts';

const script: Script = {
  id: 'scr_01HZY3',
  name: 'Bands',
  kind: 'indicator',
  source: '//@version=6\nindicator("Bands", overlay = true)\nplot(ta.sma(close, 20))',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_500_000,
  revision: 3,
};

describe('Script', () => {
  it('round-trips a script and its summary', () => {
    expect(Script.parse(JSON.parse(JSON.stringify(script)))).toEqual(script);
    const { source: _, ...summary } = script;
    const list = { scripts: [summary, { ...summary, id: 'scr_01HZY4', kind: 'library' }] };
    expect(ScriptList.parse(JSON.parse(JSON.stringify(list)))).toEqual(list);
    expect(ScriptSummary.parse(script)).toEqual(summary);
  });

  it('trims names and refuses empty, overlong or control-character ones', () => {
    expect(ScriptName.parse('  My Bands  ')).toBe('My Bands');
    expect(ScriptName.parse('x'.repeat(MAX_SCRIPT_NAME_LENGTH))).toHaveLength(250);
    for (const name of ['   ', 'x'.repeat(MAX_SCRIPT_NAME_LENGTH + 1), 'a\tb', 'a\nb']) {
      expect(ScriptName.safeParse(name).success, JSON.stringify(name)).toBe(false);
    }
  });

  it('refuses an unknown kind', () => {
    expect(Script.safeParse({ ...script, kind: 'study' }).success).toBe(false);
  });
});

describe('script routes', () => {
  it('declares list, get, create, update, delete and duplicate, each once', () => {
    expect(Object.keys(routes)).toEqual(['list', 'get', 'create', 'update', 'delete', 'duplicate']);
    const keys = Object.values(routes).map(routeKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(routes.delete.response).toBeNull();
  });

  it('takes a create, a duplicate and a revision-checked update', () => {
    expect(CreateScriptBody.parse({ name: ' New ', source: '' })).toEqual({
      name: 'New',
      source: '',
    });
    expect(DuplicateScriptBody.parse({})).toEqual({});
    expect(UpdateScriptBody.parse({ revision: 3, name: 'Renamed' })).toEqual({
      revision: 3,
      name: 'Renamed',
    });
    expect(UpdateScriptBody.safeParse({ revision: 3 }).success).toBe(false);
    expect(UpdateScriptBody.safeParse({ name: 'Renamed' }).success).toBe(false);
  });
});

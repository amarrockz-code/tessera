import { describe, expect, it } from 'vitest';
import { validateDashboard, type Dashboard } from './dashboard.js';

const ok: Dashboard = {
  uid: 'ops', title: 'Ops', schemaVersion: 1, time: { from: 'now-6h', to: 'now' },
  variables: [
    { name: 'env', type: 'custom', options: ['prod'] },
    { name: 'team', type: 'query', datasource: 'db', query: {} },
    { name: 'q', type: 'textbox', valueType: 'string', pattern: '[a-z]+' },
    { name: 'col', type: 'identifier', allowed: ['a'] },
  ],
  panels: [{ id: 1, type: 'stat', title: 'A', gridPos: { x: 18, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A' }, { refId: 'B' }] }],
  access: { viewers: [{ role: 'viewer' }, { user: 'u1' }, { group: 'g' }] },
};
const panel = ok.panels[0]!;
const bad = (patch: Record<string, unknown>) => () => validateDashboard({ ...ok, ...patch });

describe('validateDashboard', () => {
  it('accepts a well-formed dashboard', () => {
    expect(validateDashboard(ok)).toEqual(ok);
  });

  it('names the first problem', () => {
    expect(bad({ uid: 'a/b' })).toThrow('uid');
    expect(bad({ title: '' })).toThrow('title');
    expect(bad({ time: { from: 'now-1h' } })).toThrow('time');
    expect(bad({ schemaVersion: 0 })).toThrow('schemaVersion');
    expect(bad({ variables: [{ name: 'a', type: 'custom', options: [] }, { name: 'a', type: 'custom', options: [] }] })).toThrow('twice');
    expect(bad({ variables: [{ name: '__scope', type: 'custom', options: [] }] })).toThrow('valid name');
    expect(bad({ variables: [{ name: 'a', type: 'sql' }] })).toThrow('unknown type');
    expect(bad({ variables: [{ name: 'a', type: 'identifier', allowed: [] }] })).toThrow('allowed');
    expect(bad({ variables: [{ name: 'a', type: 'textbox', valueType: 'string', pattern: '(' }] })).toThrow('pattern');
    expect(bad({ panels: [panel, panel] })).toThrow('panel id 1 appears twice');
    expect(bad({ panels: [{ ...panel, id: 0 }] })).toThrow('positive integer id');
    expect(bad({ panels: [{ ...panel, gridPos: { x: 19, y: 0, w: 6, h: 4 } }] })).toThrow('24-column grid');
    expect(bad({ panels: [{ ...panel, gridPos: { x: 0, y: 0, w: 1.5, h: 4 } }] })).toThrow('24-column grid');
    expect(bad({ panels: [{ ...panel, targets: [{ refId: 'A' }, { refId: 'A' }] }] })).toThrow('refId A twice');
    expect(bad({ panels: [{ ...panel, options: [] }] })).toThrow('options');
    expect(bad({ panels: Array.from({ length: 201 }, (_, i) => ({ ...panel, id: i + 1 })) })).toThrow('at most 200');
    expect(bad({ access: { viewers: [{ role: 'a', user: 'b' }] } })).toThrow('access');
  });
});

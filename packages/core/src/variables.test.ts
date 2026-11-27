import { describe, expect, it } from 'vitest';
import { validateVariables, VariableError, type VariableDef } from './variables.js';

const defs: VariableDef[] = [
  { name: 'region', type: 'custom', options: ['eu', 'us'], multi: true },
  { name: 'service', type: 'query', datasource: 'ds1', query: {} },
  { name: 'limit', type: 'textbox', valueType: 'number', default: '10' },
  { name: 'host', type: 'textbox', valueType: 'string', pattern: '[a-z0-9-]+', maxLength: 20, default: 'db-1' },
  { name: 'metric', type: 'identifier', allowed: ['cpu', 'mem'] },
];
const queryOptions = { service: ['api', 'worker'] };

describe('validateVariables', () => {
  it('applies defaults and first options when nothing is sent', () => {
    expect(validateVariables(defs, {}, { queryOptions })).toEqual({
      region: { kind: 'values', values: ['eu', 'us'], multi: true },
      service: { kind: 'values', values: ['api'], multi: false },
      limit: { kind: 'values', values: [10], multi: false },
      host: { kind: 'values', values: ['db-1'], multi: false },
      metric: { kind: 'identifier', value: 'cpu' },
    });
  });

  it('accepts valid values', () => {
    const out = validateVariables(defs, { region: ['eu', 'us'], service: 'worker', limit: 5, host: 'db-1', metric: 'mem' }, { queryOptions });
    expect(out.region).toEqual({ kind: 'values', values: ['eu', 'us'], multi: true });
    expect(out.limit).toEqual({ kind: 'values', values: [5], multi: false });
    expect(out.metric).toEqual({ kind: 'identifier', value: 'mem' });
  });

  it.each([
    ['unknown variable', { other: 'x' }],
    ['value outside options', { region: ["eu' OR 1=1 --"] }],
    ['several values for a single-value variable', { service: ['api', 'worker'] }],
    ['non-string option value', { region: [{ toString: (): string => 'eu' }] }],
    ['non-numeric number', { limit: '1; DROP TABLE x' }],
    ['pattern miss', { host: "db'1" }],
    ['too long', { host: 'a'.repeat(21) }],
    ['identifier outside allowlist', { metric: 'password' }],
  ])('rejects %s', (_label, input) => {
    expect(() => validateVariables(defs, input, { queryOptions })).toThrow(VariableError);
  });

  it('refuses when query options were not computed', () => {
    expect(() => validateVariables(defs, {})).toThrow(/not computed/);
  });

  it('refuses reserved names', () => {
    expect(() => validateVariables([{ name: '__scope', type: 'custom', options: ['a'] }], {})).toThrow(VariableError);
  });
});

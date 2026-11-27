/**
 * Dashboard variables are the only viewer input that reaches a query, so every
 * value is checked against its definition on the server before any query runs.
 */

interface VariableBase {
  name: string;
  label?: string;
}

/** Fixed list of options typed by the dashboard author. */
export interface CustomVariable extends VariableBase {
  type: 'custom';
  options: string[];
  multi?: boolean;
  default?: string | string[];
}

/** Options come from a datasource query; the server computes them before validating. */
export interface QueryVariable extends VariableBase {
  type: 'query';
  datasource: string;
  query: Record<string, unknown>;
  multi?: boolean;
  default?: string | string[];
}

/** Free text, constrained by type, length and an optional full-match pattern. */
export interface TextboxVariable extends VariableBase {
  type: 'textbox';
  valueType: 'string' | 'number';
  pattern?: string;
  maxLength?: number;
  default?: string;
}

/** Stands for a column or table name; only values from `allowed` are accepted. */
export interface IdentifierVariable extends VariableBase {
  type: 'identifier';
  allowed: string[];
  default?: string;
}

export type VariableDef = CustomVariable | QueryVariable | TextboxVariable | IdentifierVariable;

export type ResolvedVariable =
  | { kind: 'values'; values: Array<string | number>; multi: boolean }
  | { kind: 'identifier'; value: string };

export class VariableError extends Error {
  override name = 'VariableError';
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_MAX_LENGTH = 256;

export interface ValidateOptions {
  /** Current options of each `query` variable, computed on the server. */
  queryOptions?: Record<string, string[]>;
}

/**
 * Checks browser-supplied values against the dashboard's variable definitions.
 * Unknown names, values outside the options, wrong types and pattern misses all throw.
 */
export function validateVariables(
  defs: VariableDef[],
  input: Record<string, unknown>,
  options: ValidateOptions = {},
): Record<string, ResolvedVariable> {
  const known = new Set(defs.map((d) => d.name));
  for (const key of Object.keys(input)) {
    if (!known.has(key)) throw new VariableError(`Unknown variable "${key}"`);
  }

  const out: Record<string, ResolvedVariable> = {};
  for (const def of defs) {
    if (!NAME_RE.test(def.name) || def.name.startsWith('__')) {
      throw new VariableError(`Invalid variable name "${def.name}"`);
    }
    const raw = Object.prototype.hasOwnProperty.call(input, def.name) ? input[def.name] : undefined;
    out[def.name] = resolveOne(def, raw, options);
  }
  return out;
}

function resolveOne(def: VariableDef, raw: unknown, options: ValidateOptions): ResolvedVariable {
  switch (def.type) {
    case 'custom':
    case 'query': {
      const allowed = def.type === 'custom' ? def.options : options.queryOptions?.[def.name];
      if (!allowed) throw new VariableError(`Options for variable "${def.name}" were not computed`);
      // No value and no default: multi-value selects every option, single-value the first.
      const picked = raw ?? def.default ?? (def.multi ? allowed : allowed.slice(0, 1));
      const values = Array.isArray(picked) ? picked : [picked];
      if (!def.multi && values.length > 1) throw new VariableError(`Variable "${def.name}" takes one value`);
      const set = new Set(allowed);
      for (const v of values) {
        if (typeof v !== 'string' || !set.has(v)) throw new VariableError(`Value not allowed for variable "${def.name}"`);
      }
      return { kind: 'values', values: values as string[], multi: def.multi === true };
    }
    case 'textbox': {
      const v = raw ?? def.default ?? '';
      if (def.valueType === 'number') {
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        if (!Number.isFinite(n)) throw new VariableError(`Variable "${def.name}" must be a number`);
        return { kind: 'values', values: [n], multi: false };
      }
      if (typeof v !== 'string') throw new VariableError(`Variable "${def.name}" must be text`);
      if (v.length > (def.maxLength ?? DEFAULT_MAX_LENGTH)) throw new VariableError(`Variable "${def.name}" is too long`);
      if (def.pattern !== undefined && !new RegExp(`^(?:${def.pattern})$`).test(v)) {
        throw new VariableError(`Variable "${def.name}" does not match its pattern`);
      }
      return { kind: 'values', values: [v], multi: false };
    }
    case 'identifier': {
      const v = raw ?? def.default ?? def.allowed[0];
      if (typeof v !== 'string' || !def.allowed.includes(v)) {
        throw new VariableError(`Value not allowed for variable "${def.name}"`);
      }
      return { kind: 'identifier', value: v };
    }
  }
}

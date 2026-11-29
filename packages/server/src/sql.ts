import { parseDuration } from '@tesserajs/core';
import { SafeQueryError, type QueryContext } from './plugin.js';

/**
 * SQL templating for SQL datasources.
 *
 * Macros:
 *   $__timeFilter(col)         col BETWEEN <from> AND <to>, both bound as parameters
 *   $__timeFrom, $__timeTo     the range bounds as bound timestamp parameters, e.g. for
 *                              generate_series to fill empty buckets
 *   $__timeGroup(col, $__interval | 5m)   bucket expression with an integer literal
 *   $__interval                bucket size in whole seconds, as an integer literal
 *   $__interval_ms             bucket size in ms, as an integer literal
 *   $__scope                   host-set scope (e.g. tenant id), bound as a parameter
 *   $var / ${var}              validated variable: values bound as parameters (multi
 *                              values expand to a list, for IN (...)); identifier
 *                              variables are quoted by the dialect
 *
 * Variables are never allowed inside quoted strings, and positional parameters
 * are rejected, so user SQL cannot mix its own parameters with ours.
 */

export class SqlTemplateError extends SafeQueryError {
  override name = 'SqlTemplateError';
}

export interface SqlDialect {
  name: 'postgres' | 'mysql';
  placeholder(index: number): string;
  quoteIdent(name: string): string;
  timeGroup(column: string, seconds: number): string;
  /** A bound parameter typed as a timestamp, so SQL can do date arithmetic on it. */
  timestampParam(placeholder: string): string;
}

export const postgresDialect: SqlDialect = {
  name: 'postgres',
  placeholder: (i) => `$${i}`,
  quoteIdent: (s) => `"${s.replace(/"/g, '""')}"`,
  timeGroup: (col, s) => `to_timestamp(floor(extract(epoch from ${col}) / ${s}) * ${s})`,
  timestampParam: (p) => `${p}::timestamptz`,
};

export const mysqlDialect: SqlDialect = {
  name: 'mysql',
  placeholder: () => '?',
  quoteIdent: (s) => `\`${s.replace(/`/g, '``')}\``,
  timeGroup: (col, s) => `FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(${col}) / ${s}) * ${s})`,
  timestampParam: (p) => `CAST(${p} AS DATETIME(3))`,
};

export interface InterpolatedSql {
  text: string;
  values: unknown[];
}

type SqlContext = Pick<QueryContext, 'timeRange' | 'intervalMs' | 'vars' | 'scope'>;

/** A column reference: name, schema.name, or a double-quoted / backticked name. */
const COLUMN_RE = /^(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+"|`(?:[^`]|``)+`)(?:\.(?:[A-Za-z_][A-Za-z0-9_$]*|"(?:[^"]|"")+"|`(?:[^`]|``)+`))?$/;
const NAME_AT = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/;

export function interpolateSql(sql: string, ctx: SqlContext, dialect: SqlDialect): InterpolatedSql {
  const values: unknown[] = [];
  const param = (v: unknown) => {
    values.push(v);
    return dialect.placeholder(values.length);
  };
  const intervalSeconds = Math.max(1, Math.round(ctx.intervalMs / 1000));
  const isMysql = dialect.name === 'mysql';

  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i]!;
    const next = sql[i + 1];

    if (c === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const j = end < 0 ? sql.length : end;
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === '#' && isMysql) {
      const end = sql.indexOf('\n', i);
      const j = end < 0 ? sql.length : end;
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end < 0) throw new SqlTemplateError('Unterminated /* comment');
      out += sql.slice(i, end + 2);
      i = end + 2;
      continue;
    }
    if (c === "'" || c === '"' || (c === '`' && isMysql)) {
      const j = scanQuoted(sql, i, c, isMysql);
      rejectVariablesIn(sql.slice(i, j), ctx);
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    if (c === '?' && isMysql) throw new SqlTemplateError('Placeholders (?) are not allowed; use variables');
    if (c === '$') {
      if (!isMysql) {
        const dq = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
        if (dq) {
          const tag = dq[0];
          const end = sql.indexOf(tag, i + tag.length);
          if (end < 0) throw new SqlTemplateError('Unterminated dollar-quoted string');
          rejectVariablesIn(sql.slice(i + tag.length, end), ctx);
          out += sql.slice(i, end + tag.length);
          i = end + tag.length;
          continue;
        }
        if (next !== undefined && next >= '0' && next <= '9') {
          throw new SqlTemplateError('Positional parameters ($1) are not allowed; use variables');
        }
      }
      const m = NAME_AT.exec(sql.slice(i));
      if (m) {
        const name = (m[1] ?? m[2])!;
        i += m[0].length;
        if (name.startsWith('__')) {
          const r = expandMacro(name, sql, i);
          out += r.text;
          i = r.end;
        } else {
          out += expandVariable(name);
        }
        continue;
      }
    }
    out += c;
    i++;
  }
  return { text: out, values };

  function expandVariable(name: string): string {
    const v = Object.hasOwn(ctx.vars, name) ? ctx.vars[name] : undefined;
    if (!v) throw new SqlTemplateError(`Unknown variable $${name}`);
    if (v.kind === 'identifier') return dialect.quoteIdent(v.value);
    if (v.values.length === 0) return 'NULL';
    return v.values.map(param).join(', ');
  }

  function expandMacro(name: string, src: string, at: number): { text: string; end: number } {
    switch (name) {
      case '__interval':
        return { text: String(intervalSeconds), end: at };
      case '__interval_ms':
        return { text: String(Math.max(1, Math.round(ctx.intervalMs))), end: at };
      case '__timeFrom':
      case '__timeTo': {
        const ms = name === '__timeFrom' ? ctx.timeRange.from : ctx.timeRange.to;
        // Grafana writes $__timeFrom(); accept the empty parentheses too.
        const end = src.startsWith('()', at) ? at + 2 : at;
        return { text: dialect.timestampParam(param(new Date(ms))), end };
      }
      case '__scope':
        if (ctx.scope === undefined) throw new SqlTemplateError('$__scope is used but the host sets no scope');
        return { text: param(ctx.scope), end: at };
      case '__timeFilter': {
        const { args, end } = readArgs(src, at, name);
        if (args.length !== 1) throw new SqlTemplateError('$__timeFilter takes one column');
        const col = column(args[0]!, name);
        return { text: `${col} BETWEEN ${param(new Date(ctx.timeRange.from))} AND ${param(new Date(ctx.timeRange.to))}`, end };
      }
      case '__timeGroup': {
        const { args, end } = readArgs(src, at, name);
        if (args.length !== 2) throw new SqlTemplateError('$__timeGroup takes a column and an interval');
        const col = column(args[0]!, name);
        const spec = args[1]!.replace(/^'(.*)'$/, '$1');
        let seconds: number;
        if (spec === '$__interval' || spec === '${__interval}') seconds = intervalSeconds;
        else {
          try {
            seconds = Math.max(1, Math.round(parseDuration(spec) / 1000));
          } catch {
            throw new SqlTemplateError(`Invalid interval "${spec}" in $__timeGroup`);
          }
        }
        return { text: dialect.timeGroup(col, seconds), end };
      }
      default:
        throw new SqlTemplateError(`Unknown macro $${name}`);
    }
  }
}

function column(arg: string, macro: string): string {
  if (!COLUMN_RE.test(arg)) throw new SqlTemplateError(`$${macro} needs a plain column name`);
  return arg;
}

/** Reads "(a, b)" right after a macro name. Arguments are simple: no nested parentheses. */
function readArgs(src: string, at: number, macro: string): { args: string[]; end: number } {
  if (src[at] !== '(') throw new SqlTemplateError(`$${macro} needs parentheses`);
  const close = src.indexOf(')', at);
  if (close < 0) throw new SqlTemplateError(`Unclosed $${macro}(`);
  const inner = src.slice(at + 1, close);
  if (inner.includes('(')) throw new SqlTemplateError(`$${macro} arguments cannot contain parentheses`);
  return { args: inner.split(',').map((s) => s.trim()), end: close + 1 };
}

/** Returns the index just past the closing quote. Doubled quotes escape; MySQL also allows backslash escapes. */
function scanQuoted(sql: string, start: number, quote: string, backslashEscapes: boolean): number {
  let i = start + 1;
  while (i < sql.length) {
    const c = sql[i];
    if (backslashEscapes && c === '\\' && quote !== '`') {
      i += 2;
      continue;
    }
    if (c === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  throw new SqlTemplateError('Unterminated quoted string');
}

function rejectVariablesIn(literal: string, ctx: SqlContext): void {
  const re = /\$\{?([A-Za-z_][A-Za-z0-9_]*)/g;
  for (const m of literal.matchAll(re)) {
    const name = m[1]!;
    if (name.startsWith('__') || Object.hasOwn(ctx.vars, name)) {
      throw new SqlTemplateError(`$${name} is inside quotes; write it without quotes, values are bound as parameters`);
    }
  }
}

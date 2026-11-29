import { describe, expect, it } from 'vitest';
import type { ResolvedVariable } from '@tesserajs/core';
import { interpolateSql, mysqlDialect, postgresDialect, SqlTemplateError } from './sql.js';

const from = Date.UTC(2026, 10, 27, 0, 0, 0);
const to = Date.UTC(2026, 10, 27, 6, 0, 0);
const vars: Record<string, ResolvedVariable> = {
  region: { kind: 'values', values: ['eu', 'us'], multi: true },
  none: { kind: 'values', values: [], multi: true },
  limit: { kind: 'values', values: [10], multi: false },
  metric: { kind: 'identifier', value: 'cpu"x' },
};
const ctx = { timeRange: { from, to }, intervalMs: 60_000, vars, scope: 42 };
const pg = (sql: string, c = ctx) => interpolateSql(sql, c, postgresDialect);

describe('interpolateSql (postgres)', () => {
  it('binds time filter and multi-value variables as parameters', () => {
    const r = pg('SELECT $__timeGroup(ts, $__interval) AS t, count(*) FROM ev WHERE $__timeFilter(ts) AND region IN ($region) LIMIT $limit');
    expect(r.text).toBe(
      'SELECT to_timestamp(floor(extract(epoch from ts) / 60) * 60) AS t, count(*) FROM ev WHERE ts BETWEEN $1 AND $2 AND region IN ($3, $4) LIMIT $5',
    );
    expect(r.values).toEqual([new Date(from), new Date(to), 'eu', 'us', 10]);
  });

  it('binds $__timeFrom / $__timeTo as typed timestamps, with or without ()', () => {
    const r = pg('SELECT generate_series($__timeFrom(), $__timeTo, make_interval(secs => $__interval))');
    expect(r.text).toBe('SELECT generate_series($1::timestamptz, $2::timestamptz, make_interval(secs => 60))');
    expect(r.values).toEqual([new Date(from), new Date(to)]);
    expect(interpolateSql('SELECT $__timeFrom', ctx, mysqlDialect).text).toBe('SELECT CAST(? AS DATETIME(3))');
  });

  it('quotes identifier variables and binds scope', () => {
    const r = pg('SELECT ${metric} FROM m WHERE tenant_id = $__scope');
    expect(r.text).toBe('SELECT "cpu""x" FROM m WHERE tenant_id = $1');
    expect(r.values).toEqual([42]);
  });

  it('expands an empty multi-value to NULL', () => {
    expect(pg('SELECT 1 WHERE a IN ($none)').text).toBe('SELECT 1 WHERE a IN (NULL)');
  });

  it('accepts fixed intervals and leaves strings, comments and dollar quotes alone', () => {
    const r = pg("SELECT $__timeGroup(ts, '5m'), 'cost: $5' -- $nothing\n, $$ raw $$ /* $x */");
    expect(r.text).toBe("SELECT to_timestamp(floor(extract(epoch from ts) / 300) * 300), 'cost: $5' -- $nothing\n, $$ raw $$ /* $x */");
    expect(r.values).toEqual([]);
  });

  it.each([
    ['a variable inside quotes', "SELECT * FROM t WHERE r = '$region'"],
    ['a variable inside a dollar quote', 'SELECT $q$ $region $q$'],
    ['an unknown variable', 'SELECT $missing'],
    ['a prototype name as a variable', 'SELECT $constructor'],
    ['an unknown macro', 'SELECT $__nope'],
    ['positional parameters', 'SELECT $1'],
    ['an expression in timeFilter', 'SELECT 1 WHERE $__timeFilter(ts OR 1=1)'],
    ['a subquery in timeFilter', 'SELECT 1 WHERE $__timeFilter((select 1))'],
    ['a bad interval', 'SELECT $__timeGroup(ts, 1; drop)'],
    ['an unterminated string', "SELECT 'abc"],
  ])('rejects %s', (_label, sql) => {
    expect(() => pg(sql)).toThrow(SqlTemplateError);
  });

  it('rejects $__scope when the host sets no scope', () => {
    expect(() => pg('SELECT $__scope', { ...ctx, scope: undefined as unknown as number })).toThrow(/no scope/);
  });
});

describe('interpolateSql (mysql)', () => {
  const my = (sql: string) => interpolateSql(sql, ctx, mysqlDialect);

  it('uses ? placeholders, backtick identifiers and MySQL bucketing', () => {
    const r = my('SELECT $__timeGroup(ts, $__interval), ${metric} FROM t WHERE $__timeFilter(ts) AND r IN ($region)');
    expect(r.text).toBe('SELECT FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(ts) / 60) * 60), `cpu"x` FROM t WHERE ts BETWEEN ? AND ? AND r IN (?, ?)');
    expect(r.values).toEqual([new Date(from), new Date(to), 'eu', 'us']);
  });

  it('handles backslash escapes in strings and rejects raw placeholders', () => {
    expect(my("SELECT 'it\\'s $5'").text).toBe("SELECT 'it\\'s $5'");
    expect(() => my('SELECT * FROM t WHERE a = ?')).toThrow(SqlTemplateError);
    expect(() => my("SELECT 'a\\' $region'")).toThrow(SqlTemplateError);
  });
});

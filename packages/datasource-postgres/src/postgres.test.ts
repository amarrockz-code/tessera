import { afterAll, describe, expect, it } from 'vitest';
import type { ResolvedVariable } from '@tesserajs/core';
import { SafeQueryError, type QueryContext } from '@tesserajs/server';
import plugin, { type PostgresConfig } from './index.js';

/**
 * Runs against a real Postgres. Set TESSERA_TEST_PG_URL, e.g.
 *   TESSERA_TEST_PG_URL=postgres://tessera_ro:secret@localhost:5432/tessera_test pnpm test
 * Skipped when unset.
 */
const url = process.env.TESSERA_TEST_PG_URL;

function configFrom(u: string, extra: Partial<PostgresConfig> = {}): PostgresConfig {
  const p = new URL(u);
  return {
    host: p.hostname,
    port: Number(p.port || 5432),
    database: p.pathname.slice(1),
    user: decodeURIComponent(p.username),
    password: decodeURIComponent(p.password),
    ...extra,
  };
}

const vars: Record<string, ResolvedVariable> = {
  region: { kind: 'values', values: ['eu', 'us'], multi: true },
};
const ctx = (signal = new AbortController().signal): QueryContext => ({
  timeRange: { from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 0, 2) },
  intervalMs: 3_600_000,
  maxDataPoints: 100,
  vars,
  scope: 7,
  signal,
});

describe.skipIf(!url)('postgres datasource (live)', () => {
  const ds = plugin.create(configFrom(url ?? 'postgres://x@localhost/x', { rowLimit: 5, statementTimeoutMs: 500 }));
  afterAll(() => ds.dispose());

  it('returns a columnar frame with typed fields', async () => {
    const [frame] = await ds.query(
      {
        rawSql: `SELECT $__timeGroup(t, $__interval) AS time, r AS region, 1::bigint AS n
                 FROM (VALUES ('2026-01-01T10:20:00Z'::timestamptz, 'eu'), ('2026-01-01T11:05:00Z'::timestamptz, 'us'), ('2026-01-01T11:30:00Z'::timestamptz, 'ap')) v(t, r)
                 WHERE $__timeFilter(t) AND r IN ($region) AND $__scope = 7 ORDER BY 1`,
      },
      ctx(),
    );
    expect(frame!.fields.map((f) => [f.name, f.type])).toEqual([['time', 'time'], ['region', 'string'], ['n', 'number']]);
    expect(frame!.fields[0]!.values).toEqual([Date.UTC(2026, 0, 1, 10), Date.UTC(2026, 0, 1, 11)]);
    expect(frame!.fields[2]!.values).toEqual([1, 1]);
  });

  it('lists readable tables and columns, without system catalogs', async () => {
    const { tables } = await ds.schema!(new AbortController().signal);
    for (const t of tables) {
      expect(t.name).not.toMatch(/^(pg_catalog|information_schema)\./);
      expect(t.columns.length).toBeGreaterThan(0);
    }
  });

  it('blocks writes through the read-only transaction', async () => {
    await expect(ds.query({ rawSql: 'CREATE TEMP TABLE tessera_probe (a int)' }, ctx())).rejects.toThrow(/read-only transaction/);
  });

  it('accepts only one statement', async () => {
    await expect(ds.query({ rawSql: 'SELECT 1; SELECT 2' }, ctx())).rejects.toThrow();
  });

  it('enforces the row limit', async () => {
    await expect(ds.query({ rawSql: 'SELECT generate_series(1, 6)' }, ctx())).rejects.toBeInstanceOf(SafeQueryError);
  });

  it('enforces the statement timeout', async () => {
    await expect(ds.query({ rawSql: 'SELECT pg_sleep(2)' }, ctx())).rejects.toThrow(/statement timeout/);
  });

  it('cancels on abort', async () => {
    const ac = new AbortController();
    const p = ds.query({ rawSql: 'SELECT pg_sleep(0.4)' }, ctx(ac.signal));
    setTimeout(() => ac.abort(), 50);
    await expect(p).rejects.toThrow(/cancelled/);
  });

  it('still works after failures (connections are not left in a bad state)', async () => {
    const [frame] = await ds.query({ rawSql: 'SELECT 1 AS one' }, ctx());
    expect(frame!.fields[0]!.values).toEqual([1]);
  });
});

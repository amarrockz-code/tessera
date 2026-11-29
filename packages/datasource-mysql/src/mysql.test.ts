import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedVariable } from '@tesserajs/core';
import { SafeQueryError, type QueryContext } from '@tesserajs/server';
import plugin, { writePrivileges, type MysqlConfig } from './index.js';

/**
 * Runs against a real MySQL 8. Set both:
 *   TESSERA_TEST_MYSQL_URL     a user with SELECT only on the test database
 *   TESSERA_TEST_MYSQL_RW_URL  a user with ALL on it, used to seed and to prove the
 *                              read-only session holds even when grants would allow writes
 * The seed creates a function, so a server with binary logging needs
 * log_bin_trust_function_creators = 1. Skipped when unset.
 */
const roUrl = process.env.TESSERA_TEST_MYSQL_URL;
const rwUrl = process.env.TESSERA_TEST_MYSQL_RW_URL;

function configFrom(u: string, extra: Partial<MysqlConfig> = {}): MysqlConfig {
  const p = new URL(u);
  return {
    host: p.hostname,
    port: Number(p.port || 3306),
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

// A cross join big enough to run for several seconds.
const SLOW_SQL = 'SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c';

describe('writePrivileges', () => {
  it('accepts SELECT-only grants', () => {
    expect(writePrivileges([
      "GRANT USAGE ON *.* TO `ro`@`%`",
      'GRANT SELECT, SHOW VIEW ON `app`.* TO `ro`@`%`',
      'GRANT SELECT (`id`, `name`) ON `app`.`users` TO `ro`@`%`',
    ])).toEqual([]);
  });

  it('flags writes, admin rights, EXECUTE, grant option and roles', () => {
    expect(writePrivileges([
      'GRANT SELECT, INSERT, UPDATE ON `app`.* TO `rw`@`%`',
      'GRANT EXECUTE ON `app`.* TO `rw`@`%`',
      'GRANT BACKUP_ADMIN ON *.* TO `rw`@`%`',
      'GRANT SELECT ON `app`.* TO `rw`@`%` WITH GRANT OPTION',
      'GRANT `reporting`@`%` TO `rw`@`%`',
    ])).toEqual(['INSERT', 'UPDATE', 'EXECUTE', 'BACKUP_ADMIN', 'GRANT OPTION', 'a granted role (grant SELECT directly instead)']);
    expect(writePrivileges(['GRANT ALL PRIVILEGES ON `app`.* TO `rw`@`%`'])).toEqual(['ALL PRIVILEGES']);
  });
});

describe.skipIf(!roUrl || !rwUrl)('mysql datasource (live)', () => {
  const ro = plugin.create(configFrom(roUrl ?? 'mysql://x@localhost/x', { rowLimit: 5, statementTimeoutMs: 500 }));
  const rw = plugin.create(configFrom(rwUrl ?? 'mysql://x@localhost/x', { statementTimeoutMs: 2_000 }));

  beforeAll(async () => {
    // Seed through a plain connection: the datasource itself cannot write.
    const mysql = (await import('mysql2/promise')).default;
    const { host, port, database, user, password } = configFrom(rwUrl!);
    const conn = await mysql.createConnection({ host, port, database, user, password, multipleStatements: true, timezone: 'Z' });
    await conn.query(`
      DROP TABLE IF EXISTS events; DROP FUNCTION IF EXISTS bump;
      CREATE TABLE events (t DATETIME(3) NOT NULL, region VARCHAR(8) NOT NULL, tenant INT NOT NULL, n BIGINT NOT NULL, amount DECIMAL(10,2), note TEXT);
      INSERT INTO events VALUES
        ('2026-01-01 10:20:00', 'eu', 7, 1, 1.50, 'a'),
        ('2026-01-01 11:05:00', 'us', 7, 2, 2.25, 'b'),
        ('2026-01-01 11:30:00', 'ap', 7, 4, NULL, NULL),
        ('2026-01-01 11:40:00', 'eu', 8, 8, 9.99, 'other tenant');
      CREATE FUNCTION bump() RETURNS INT DETERMINISTIC MODIFIES SQL DATA
        BEGIN INSERT INTO events VALUES (NOW(), 'xx', 7, 0, NULL, NULL); RETURN 1; END;
    `);
    await conn.end();
  });
  afterAll(() => Promise.all([ro.dispose(), rw.dispose()]));

  it('returns a columnar frame with typed fields, bound variables and scope', async () => {
    const [frame] = await ro.query(
      {
        rawSql: `SELECT $__timeGroup(t, $__interval) AS time, region, SUM(n) AS n, SUM(amount) AS amount, MAX(note) AS note
                 FROM events WHERE $__timeFilter(t) AND region IN ($region) AND tenant = $__scope
                 GROUP BY 1, 2 ORDER BY 1`,
      },
      ctx(),
    );
    expect(frame!.fields.map((f) => [f.name, f.type])).toEqual([
      ['time', 'time'], ['region', 'string'], ['n', 'number'], ['amount', 'number'], ['note', 'string'],
    ]);
    expect(frame!.fields[0]!.values).toEqual([Date.UTC(2026, 0, 1, 10), Date.UTC(2026, 0, 1, 11)]);
    expect(frame!.fields[2]!.values).toEqual([1, 2]);
    expect(frame!.fields[3]!.values).toEqual([1.5, 2.25]);
  });

  it('binds $__timeFrom and $__timeTo as timestamps', async () => {
    const [frame] = await ro.query({ rawSql: 'SELECT TIMESTAMPDIFF(HOUR, $__timeFrom, $__timeTo()) AS h' }, ctx());
    expect(frame!.fields[0]!.values).toEqual([24]);
  });

  it('runs only read statements', async () => {
    await expect(rw.query({ rawSql: "INSERT INTO events VALUES (NOW(), 'zz', 7, 0, NULL, NULL)" }, ctx())).rejects.toBeInstanceOf(SafeQueryError);
    await expect(rw.query({ rawSql: '/* hi */ DROP TABLE events' }, ctx())).rejects.toBeInstanceOf(SafeQueryError);
  });

  it('blocks writes inside a SELECT through the read-only session, even for a user allowed to write', async () => {
    await expect(rw.query({ rawSql: 'SELECT bump()' }, ctx())).rejects.toThrow(/READ ONLY transaction/);
    const [frame] = await rw.query({ rawSql: "SELECT COUNT(*) AS c FROM events WHERE region = 'xx'" }, ctx());
    expect(frame!.fields[0]!.values).toEqual([0]);
  });

  it('accepts only one statement', async () => {
    await expect(ro.query({ rawSql: 'SELECT 1; SELECT 2' }, ctx())).rejects.toThrow();
  });

  it('enforces the row limit', async () => {
    await expect(ro.query({ rawSql: 'WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 6) SELECT i FROM s' }, ctx()))
      .rejects.toThrow(/more than 5 rows/);
  });

  it('enforces the statement timeout', async () => {
    await expect(ro.query({ rawSql: SLOW_SQL }, ctx())).rejects.toThrow(/timed out after 500 ms/);
  });

  it('cancels on abort', async () => {
    const ac = new AbortController();
    const p = rw.query({ rawSql: SLOW_SQL }, ctx(ac.signal));
    setTimeout(() => ac.abort(), 100);
    await expect(p).rejects.toThrow(/cancelled/);
  });

  it('still works after failures (connections are not left in a bad state)', async () => {
    for (let i = 0; i < 6; i++) {
      const [frame] = await ro.query({ rawSql: 'SELECT 1 AS one' }, ctx());
      expect(frame!.fields[0]!.values).toEqual([1]);
    }
  });

  it('lists the tables and columns the user can read', async () => {
    const { tables } = await ro.schema!(new AbortController().signal);
    expect(tables.find((t) => t.name === 'events')?.columns.map((c) => c.name)).toEqual(['t', 'region', 'tenant', 'n', 'amount', 'note']);
  });

  it('testConnection accepts a SELECT-only user and rejects one that can write', async () => {
    expect(await ro.testConnection()).toEqual({ ok: true, message: 'Connected with a read-only user' });
    const res = await rw.testConnection();
    expect(res.ok).toBe(false);
    expect(res.message).toMatch(/ALL PRIVILEGES/);
  });
});

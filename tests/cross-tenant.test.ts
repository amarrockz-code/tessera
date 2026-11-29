import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Dashboard, Panel } from '@tesserajs/core';
import { createTessera, memoryStore, type ConfiguredDatasource, type TesseraUser } from '@tesserajs/server';
import postgres from '@tesserajs/datasource-postgres';
import mysql from '@tesserajs/datasource-mysql';
import redis from '@tesserajs/datasource-redis';
import prometheus from '@tesserajs/datasource-prometheus';

/**
 * Cross-tenant isolation, end to end: a browser-shaped request goes through the real
 * handler to a real database, and the tenant comes only from the logged-in user ($__scope).
 * Each datasource runs when its URL is set (see README), and is skipped otherwise.
 */
const PG = process.env.TESSERA_TEST_PG_URL;
const MY_RO = process.env.TESSERA_TEST_MYSQL_URL;
const MY_RW = process.env.TESSERA_TEST_MYSQL_RW_URL;
// db 14: redis.test.ts flushes db 15 and test files run in parallel.
const REDIS = process.env.TESSERA_TEST_REDIS_URL?.replace(/\/\d+$/, '/14');
const PROM = process.env.TESSERA_TEST_PROM_URL;

const ORIGIN = 'http://host.test';
const users: Record<string, TesseraUser> = {
  acme: { id: 'u-acme', roles: ['viewer'], scope: 'acme' },
  globex: { id: 'u-globex', roles: ['viewer'], scope: 'globex' },
  // Prometheus labels its own scrape job "prometheus".
  prom: { id: 'u-prom', roles: ['viewer'], scope: 'prometheus' },
  unscoped: { id: 'u-admin', roles: ['superadmin'] },
};

const sqlUrl = (u: string) => {
  const p = new URL(u);
  return { host: p.hostname, port: Number(p.port), database: p.pathname.slice(1), user: decodeURIComponent(p.username), password: decodeURIComponent(p.password) };
};

const panel = (id: number, datasource: string, target: Record<string, unknown>): Panel =>
  ({ id, type: 'table', title: `p${id}`, datasource, gridPos: { x: 0, y: id, w: 24, h: 4 }, targets: [{ refId: 'A', ...target }] }) as Panel;

const SQL_BY_SCOPE = 'SELECT item FROM tenant_orders WHERE tenant = $__scope ORDER BY item';
const SQL_BY_SCOPE_AND_ITEM = 'SELECT item FROM tenant_orders WHERE tenant = $__scope AND item = $item ORDER BY item';

const dashboard: Dashboard = {
  uid: 'tenants',
  title: 'Tenants',
  schemaVersion: 1,
  time: { from: 'now-1h', to: 'now' },
  variables: [{ name: 'item', type: 'textbox', valueType: 'string', maxLength: 200, default: 'none' }],
  panels: [
    panel(1, 'pg', { rawSql: SQL_BY_SCOPE }),
    panel(2, 'pg', { rawSql: SQL_BY_SCOPE_AND_ITEM }),
    panel(3, 'my', { rawSql: SQL_BY_SCOPE }),
    panel(4, 'my', { rawSql: SQL_BY_SCOPE_AND_ITEM }),
    // Redis keys are full names that must start with the tenant's prefix.
    panel(5, 'rd', { mode: 'command', command: 'HGETALL', key: 'tenant:$__scope:orders' }),
    panel(6, 'rd', { mode: 'scan', pattern: 'tenant:$__scope:*', command: 'TYPE' }),
    panel(8, 'rd', { mode: 'command', command: 'HGETALL', key: 'tenant:globex:orders' }),
    panel(7, 'pm', { expr: 'up{job="$__scope"}', instant: true }),
  ],
  access: { viewers: [{ role: 'viewer' }] },
};

const datasources: Record<string, ConfiguredDatasource> = {
  ...(PG && { pg: { plugin: postgres, config: sqlUrl(PG) } }),
  ...(MY_RO && { my: { plugin: mysql, config: sqlUrl(MY_RO) } }),
  ...(REDIS && { rd: { plugin: redis, config: { url: REDIS, keyPrefix: 'tenant:$__scope:' } } }),
  ...(PROM && { pm: { plugin: prometheus, config: { url: PROM } } }),
};

const tessera = createTessera({
  basePath: '/tessera',
  store: memoryStore([dashboard]),
  datasources,
  currentUser: (req) => users[req.headers.get('x-user') ?? ''] ?? null,
  onError: () => {},
});

async function query(user: string, panelId: number, extra: Record<string, unknown> = {}) {
  const res = await tessera.handle(new Request(`${ORIGIN}/tessera/query`, {
    method: 'POST',
    headers: { 'x-user': user, 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ dashboardUid: 'tenants', panelId, timeRange: { from: 'now-1h', to: 'now' }, vars: {}, ...extra }),
  }));
  const body = (await res.json()) as { results?: Array<{ frames?: Array<{ fields: Array<{ name: string; values: unknown[] }> }>; error?: string }>; error?: string };
  return { status: res.status, body, result: body.results?.[0] };
}

const column = (r: Awaited<ReturnType<typeof query>>['result'], name?: string) => {
  const f = r?.frames?.[0]?.fields;
  return (name ? f?.find((x) => x.name === name) : f?.[0])?.values ?? [];
};

/** The same checks for every datasource that can filter by $__scope. */
function isolationSuite(byScope: number, byItem: number | undefined, rowsFor: { acme: unknown[]; globex: unknown[] }, columnName?: string) {
  it('each tenant sees only its own rows', async () => {
    expect(column((await query('acme', byScope)).result, columnName)).toEqual(rowsFor.acme);
    expect(column((await query('globex', byScope)).result, columnName)).toEqual(rowsFor.globex);
    // Again, in the other order and in parallel: cached or shared results never cross tenants.
    const [g, a] = await Promise.all([query('globex', byScope), query('acme', byScope)]);
    expect(column(g.result, columnName)).toEqual(rowsFor.globex);
    expect(column(a.result, columnName)).toEqual(rowsFor.acme);
  });

  it('the browser cannot set the scope', async () => {
    const res = await query('acme', byScope, { vars: { __scope: 'globex' } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/globex-/);
  });

  it('a user without a scope gets an error, not every tenant', async () => {
    const { result } = await query('unscoped', byScope);
    expect(result?.frames).toBeUndefined();
    expect(result?.error).toMatch(/sets no scope|needs a user scope/);
  });

  if (byItem !== undefined) {
    it('an injected variable value is data, not SQL', async () => {
      for (const item of ["x' OR '1'='1", "x' OR tenant <> 'acme", 'acme-1" OR 1=1 -- ', "' UNION SELECT item FROM tenant_orders -- "]) {
        const { result } = await query('acme', byItem, { vars: { item } });
        expect(result?.error).toBeUndefined();
        expect(column(result)).toEqual([]);
      }
      expect(column((await query('acme', byItem, { vars: { item: 'globex-1' } })).result)).toEqual([]);
      expect(column((await query('acme', byItem, { vars: { item: 'acme-1' } })).result)).toEqual(['acme-1']);
    });
  }
}

const SEED_SQL = [
  'DROP TABLE IF EXISTS tenant_orders',
  'CREATE TABLE tenant_orders (tenant VARCHAR(16) NOT NULL, item VARCHAR(16) NOT NULL)',
  "INSERT INTO tenant_orders VALUES ('acme', 'acme-1'), ('acme', 'acme-2'), ('globex', 'globex-1')",
];
const ROWS = { acme: ['acme-1', 'acme-2'], globex: ['globex-1'] };

afterAll(() => tessera.dispose());

describe.skipIf(!PG)('cross-tenant: postgres', () => {
  beforeAll(async () => {
    const pg = (await import('pg')).default;
    const client = new pg.Client({ connectionString: PG });
    await client.connect();
    for (const s of SEED_SQL) await client.query(s);
    await client.end();
  });
  isolationSuite(1, 2, ROWS);
});

describe.skipIf(!MY_RO || !MY_RW)('cross-tenant: mysql', () => {
  beforeAll(async () => {
    const m = (await import('mysql2/promise')).default;
    const conn = await m.createConnection(sqlUrl(MY_RW!));
    for (const s of SEED_SQL) await conn.query(s);
    await conn.end();
  });
  isolationSuite(3, 4, ROWS);
});

describe.skipIf(!REDIS)('cross-tenant: redis (key prefix)', () => {
  beforeAll(async () => {
    const Redis = (await import('ioredis')).default;
    const r = new Redis(REDIS!);
    await r.flushdb();
    await r.hset('tenant:acme:orders', { 'acme-1': '1', 'acme-2': '2' });
    await r.hset('tenant:globex:orders', { 'globex-1': '1' });
    await r.set('tenant:globex:secret', 'x');
    await r.quit();
  });
  afterAll(async () => {
    const Redis = (await import('ioredis')).default;
    const r = new Redis(REDIS!);
    await r.flushdb();
    await r.quit();
  });
  isolationSuite(5, undefined, { acme: ['acme-1', 'acme-2'], globex: ['globex-1'] }, 'field');

  it('SCAN stays inside the tenant prefix', async () => {
    expect(column((await query('acme', 6)).result, 'key')).toEqual(['tenant:acme:orders']);
    expect([...column((await query('globex', 6)).result, 'key')].sort()).toEqual(['tenant:globex:orders', 'tenant:globex:secret']);
  });

  it("a panel naming another tenant's key is refused", async () => {
    const { result } = await query('acme', 8);
    expect(result?.frames).toBeUndefined();
    expect(result?.error).toMatch(/must start with "tenant:acme:"/);
    expect(column((await query('globex', 8)).result, 'field')).toEqual(['globex-1']);
  });
});

describe.skipIf(!PROM)('cross-tenant: prometheus (label matcher)', () => {
  it('scope selects series by label; other tenants get none', async () => {
    expect(column((await query('prom', 7)).result, 'value')).toEqual([1]);
    expect(column((await query('acme', 7)).result, 'value')).toEqual([]);
    expect((await query('acme', 7, { vars: { __scope: 'prometheus' } })).status).toBe(400);
  });
});

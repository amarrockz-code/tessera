import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Dashboard } from '@tesserajs/core';
import { createKeyring, createTessera, generateSecretKey, type TesseraUser } from '@tesserajs/server';
import postgres from '@tesserajs/datasource-postgres';
import { migrate, postgresStore } from '@tesserajs/store-postgres';

/**
 * The editor flow end to end on a live Postgres: an admin adds a datasource through the API
 * (password encrypted in the store), an editor saves a dashboard on it, a viewer queries it.
 * Skipped without TESSERA_TEST_PG_URL.
 */
const PG = process.env.TESSERA_TEST_PG_URL;
const schema = `tessera_editor_test_${Math.random().toString(36).slice(2, 8)}`;
const ORIGIN = 'http://host.test';
const users: Record<string, TesseraUser> = {
  admin: { id: 'u-admin', roles: ['superadmin'] },
  editor: { id: 'u-editor', roles: ['editor'] },
  viewer: { id: 'u-viewer', roles: ['viewer'] },
};

describe.skipIf(!PG)('editor with the Postgres store (live)', () => {
  const pool = new pg.Pool({ connectionString: PG, max: 2 });
  const store = postgresStore({ pool, schema, keyring: createKeyring(`k1:${generateSecretKey()}`) });
  const tessera = createTessera({
    basePath: '/t',
    store,
    datasourceStore: store,
    plugins: [postgres],
    permissions: { 'dashboard.view': ['*'], 'dashboard.edit': ['superadmin', 'editor'], 'query.adhoc': ['superadmin'], 'datasource.manage': ['superadmin'] },
    currentUser: (req) => users[req.headers.get('x-user') ?? ''] ?? null,
  });
  const call = async (method: string, path: string, user: string, body?: unknown) => {
    const res = await tessera.handle(new Request(ORIGIN + '/t' + path, {
      method, headers: { 'x-user': user, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: res.status, body: (await res.json()) as any };
  };

  beforeAll(() => migrate({ pool, schema }));
  afterAll(async () => {
    await tessera.dispose();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('adds a datasource, saves a dashboard on it, and serves it to a viewer', async () => {
    const u = new URL(PG!);
    const password = decodeURIComponent(u.password);
    const added = await call('PUT', '/datasources/main', 'admin', {
      type: 'postgres', name: 'Main',
      config: { host: u.hostname, port: Number(u.port || 5432), database: u.pathname.slice(1), user: decodeURIComponent(u.username) },
      secrets: { password },
    });
    expect(added.status).toBe(201);
    const { rows } = await pool.query(`SELECT secrets::text AS s FROM "${schema}".datasources`);
    expect(rows[0].s).not.toContain(password);

    const preview = await call('POST', '/query/adhoc', 'admin', { datasource: 'main', targets: [{ refId: 'A', rawSql: 'SELECT 41 + 1 AS n' }] });
    expect(preview.body.results[0].frames[0].fields[0].values).toEqual([42]);

    const dashboard: Dashboard = {
      uid: 'live', title: 'Live', schemaVersion: 1, time: { from: 'now-1h', to: 'now' }, variables: [],
      panels: [{ id: 1, type: 'stat', title: 'n', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: 'main', targets: [{ refId: 'A', rawSql: 'SELECT 41 + 1 AS n' }] }],
      access: { viewers: [{ role: 'viewer' }] },
    };
    expect((await call('PUT', '/dashboards/live', 'editor', { dashboard, expectedVersion: 0 })).status).toBe(201);
    const q = await call('POST', '/query', 'viewer', { dashboardUid: 'live', panelId: 1 });
    expect(q.body.results[0].frames[0].fields[0].values).toEqual([42]);
    expect((await call('GET', '/dashboards/live', 'viewer')).body.dashboard.panels[0].targets).toEqual([{ refId: 'A' }]);
    expect((await call('GET', '/dashboards/live/versions', 'editor')).body.versions).toHaveLength(1);
  });
});

import { describe, expect, it } from 'vitest';
import type { Dashboard, DataFrame } from '@tesserajs/core';
import { createTessera, memoryStore, type QueryEvent, type TesseraConfig, type TesseraUser } from './handler.js';
import type { DatasourcePlugin, QueryContext } from './plugin.js';
import {
  VersionConflictError,
  type DashboardVersionInfo,
  type DatasourceStore,
  type StoredDatasource,
  type WritableDashboardStore,
} from './store.js';

const ORIGIN = 'http://host.test';

const users: Record<string, TesseraUser> = {
  admin: { id: 'u-admin', roles: ['superadmin'], scope: 'tenant-a' },
  editor: { id: 'u-editor', roles: ['editor'] },
  viewer: { id: 'u-viewer', roles: ['viewer'] },
};

const base = (uid = 'ops', extra: Partial<Dashboard> = {}): Dashboard => ({
  uid, title: 'Ops', schemaVersion: 1, time: { from: 'now-6h', to: 'now' }, variables: [],
  panels: [{ id: 1, type: 'stat', title: 'Count', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A', sql: 'SELECT 1' }] }],
  access: { viewers: [{ role: 'viewer' }] },
  ...extra,
});

/** In-memory versions of the Postgres store's contracts, with the same conflict rules. */
function writableStore(initial: Dashboard[] = []): WritableDashboardStore {
  const current = new Map<string, Dashboard>();
  const history = new Map<string, Array<{ d: Dashboard; info: DashboardVersionInfo }>>();
  for (const d of initial) current.set(d.uid, { ...d, version: 1 });
  return {
    list: async () => [...current.values()],
    get: async (uid) => current.get(uid),
    async save(d, { expectedVersion, userId, message }) {
      const now = current.get(d.uid)?.version ?? 0;
      if (now !== expectedVersion) throw new VersionConflictError(current.has(d.uid) ? now : null);
      const saved = { ...d, version: now + 1 };
      current.set(d.uid, saved);
      const list = history.get(d.uid) ?? [];
      list.unshift({ d: saved, info: { version: saved.version, createdAt: 'now', createdBy: userId ?? null, message: message ?? null } });
      history.set(d.uid, list);
      return saved;
    },
    async delete(uid) {
      history.delete(uid);
      return current.delete(uid);
    },
    versions: async (uid) => (history.get(uid) ?? []).map((v) => v.info),
    getVersion: async (uid, n) => history.get(uid)?.find((v) => v.info.version === n)?.d,
  };
}

function datasourceStore(): DatasourceStore & { raw: Map<string, StoredDatasource> } {
  const raw = new Map<string, StoredDatasource>();
  const summary = (d: StoredDatasource) => ({ id: d.id, type: d.type, name: d.name, config: d.config, secretFields: Object.keys(d.secrets).sort(), updatedAt: d.updatedAt });
  return {
    raw,
    listDatasources: async () => [...raw.values()].map(summary),
    getDatasource: async (id) => raw.get(id),
    async saveDatasource({ id, type, name, config, secrets = {} }) {
      const kept = { ...(raw.get(id)?.secrets ?? {}) };
      for (const [f, v] of Object.entries(secrets)) {
        if (v === null) delete kept[f];
        else kept[f] = v;
      }
      const d = { id, type, name, config, secrets: kept, updatedAt: 'now' };
      raw.set(id, d);
      return summary(d);
    },
    deleteDatasource: async (id) => raw.delete(id),
  };
}

function setup(overrides: Partial<TesseraConfig> = {}) {
  const calls: Array<{ config: Record<string, unknown>; query: Record<string, unknown>; ctx: QueryContext }> = [];
  const created: Array<Record<string, unknown>> = [];
  const disposed: Array<Record<string, unknown>> = [];
  const plugin: DatasourcePlugin<Record<string, unknown>, Record<string, unknown>> = {
    type: 'fake',
    configSchema: { type: 'object' },
    querySchema: { type: 'object' },
    secretFields: ['password'],
    create(config) {
      created.push(config);
      return {
        async query(query, ctx) {
          calls.push({ config, query, ctx });
          if (query.sql === 'SELECT team') return [frame(['red', 'blue'])];
          if (query.sql === 'BROKEN') throw new Error('relation "secret_table" does not exist');
          return [frame([42])];
        },
        testConnection: async () => (config.password === 'right' ? { ok: true, message: 'Connected' } : { ok: false, message: 'Bad password' }),
        schema: async () => ({ tables: [{ name: 'orders', columns: [{ name: 'id', type: 'integer' }] }] }),
        dispose: async () => { disposed.push(config); },
      };
    },
  };
  const store = writableStore([base()]);
  const dsStore = datasourceStore();
  const events: QueryEvent[] = [];
  const tessera = createTessera({
    basePath: '/api/tessera',
    store,
    datasources: { db: { plugin, config: { fixed: true } } },
    datasourceStore: dsStore,
    plugins: [plugin],
    permissions: { 'dashboard.view': ['*'], 'dashboard.edit': ['superadmin', 'editor'], 'query.adhoc': ['superadmin'], 'datasource.manage': ['superadmin'] },
    currentUser: (req) => users[req.headers.get('x-user') ?? ''] ?? null,
    onError: () => {},
    onQuery: (e) => events.push(e),
    ...overrides,
  });
  return { tessera, store, dsStore, calls, created, disposed, events };
}

function frame(values: unknown[]): DataFrame {
  return { fields: [{ name: 'v', type: typeof values[0] === 'number' ? 'number' : 'string', values }] } as DataFrame;
}

const req = (method: string, path: string, user: string, body?: unknown, origin?: string) =>
  new Request(ORIGIN + '/api/tessera' + path, {
    method,
    headers: { 'x-user': user, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

async function call(t: ReturnType<typeof setup>['tessera'], r: Request) {
  const res = await t.handle(r);
  return { status: res.status, body: (await res.json()) as any };
}

describe('saving dashboards', () => {
  it('creates, updates and refuses a stale save', async () => {
    const { tessera } = setup();
    const created = await call(tessera, req('PUT', '/dashboards/new', 'editor', { dashboard: base('new'), expectedVersion: 0, message: 'first' }));
    expect(created.status).toBe(201);
    expect(created.body.dashboard.version).toBe(1);

    const updated = await call(tessera, req('PUT', '/dashboards/new', 'editor', { dashboard: { ...base('new'), title: 'Renamed' }, expectedVersion: 1 }));
    expect(updated.status).toBe(200);
    expect(updated.body.dashboard).toMatchObject({ title: 'Renamed', version: 2 });

    const stale = await call(tessera, req('PUT', '/dashboards/new', 'admin', { dashboard: base('new'), expectedVersion: 1 }));
    expect(stale.status).toBe(409);
    expect(stale.body.currentVersion).toBe(2);
    expect((await call(tessera, req('GET', '/dashboards/new', 'editor'))).body.dashboard.title).toBe('Renamed');
  });

  it('keeps versions editors can list and open', async () => {
    const { tessera } = setup();
    await call(tessera, req('PUT', '/dashboards/v', 'editor', { dashboard: base('v'), expectedVersion: 0, message: 'first' }));
    await call(tessera, req('PUT', '/dashboards/v', 'editor', { dashboard: { ...base('v'), title: 'Two' }, expectedVersion: 1 }));
    const list = await call(tessera, req('GET', '/dashboards/v/versions', 'editor'));
    expect(list.body.versions.map((v: DashboardVersionInfo) => [v.version, v.createdBy, v.message])).toEqual([[2, 'u-editor', null], [1, 'u-editor', 'first']]);
    expect((await call(tessera, req('GET', '/dashboards/v/versions/1', 'editor'))).body.dashboard.title).toBe('Ops');
    expect((await call(tessera, req('GET', '/dashboards/v/versions/9', 'editor'))).status).toBe(404);
  });

  it('validates before saving', async () => {
    const { tessera, store } = setup();
    const put = (dashboard: unknown, uid = 'ops') => call(tessera, req('PUT', `/dashboards/${uid}`, 'editor', { dashboard, expectedVersion: 1 }));
    const offGrid = base('ops', { panels: [{ ...base().panels[0]!, gridPos: { x: 20, y: 0, w: 6, h: 4 } }] });
    expect(await put(offGrid)).toMatchObject({ status: 400, body: { error: 'panel 1 must fit the 24-column grid' } });
    expect(await put(base('other'))).toMatchObject({ status: 400, body: { error: 'Dashboard uid does not match the URL' } });
    const typo = base('ops', { panels: [{ ...base().panels[0]!, datasource: 'dbb' }] });
    expect(await put(typo)).toMatchObject({ status: 400, body: { error: 'Unknown datasource "dbb"' } });
    const badVar = base('ops', { variables: [{ name: '__x', type: 'custom', options: [] }] });
    expect((await put(badVar)).status).toBe(400);
    expect((await call(tessera, req('PUT', '/dashboards/ops', 'editor', { dashboard: base() }))).status).toBe(400);
    expect((await store.get('ops'))!.version).toBe(1);
  });

  it('deletes', async () => {
    const { tessera } = setup();
    expect((await call(tessera, req('DELETE', '/dashboards/ops', 'editor'))).status).toBe(200);
    expect((await call(tessera, req('DELETE', '/dashboards/ops', 'editor'))).status).toBe(404);
    expect((await call(tessera, req('GET', '/dashboards/ops', 'editor'))).status).toBe(404);
  });

  it('is editor-only, same-origin only, and off for read-only stores', async () => {
    const { tessera, store } = setup();
    const body = { dashboard: { ...base(), title: 'Hacked' }, expectedVersion: 1 };
    expect((await call(tessera, req('PUT', '/dashboards/ops', 'viewer', body))).status).toBe(403);
    expect((await call(tessera, req('DELETE', '/dashboards/ops', 'viewer'))).status).toBe(403);
    expect((await call(tessera, req('GET', '/dashboards/ops/versions', 'viewer'))).status).toBe(403);
    expect((await call(tessera, req('PUT', '/dashboards/ops', 'editor', body, 'https://evil.test'))).status).toBe(403);
    expect((await store.get('ops'))!.title).toBe('Ops');

    const ro = setup({ store: memoryStore([base()]) });
    expect((await call(ro.tessera, req('PUT', '/dashboards/ops', 'editor', body))).status).toBe(405);
  });
});

describe('ad-hoc queries', () => {
  const adhoc = (user: string, body: Record<string, unknown> = {}) =>
    req('POST', '/query/adhoc', user, { datasource: 'db', targets: [{ refId: 'A', sql: 'SELECT 2' }], ...body });

  it('need query.adhoc', async () => {
    const { tessera, calls } = setup();
    expect((await call(tessera, adhoc('viewer'))).status).toBe(403);
    expect((await call(tessera, adhoc('editor'))).status).toBe(403); // edit alone is not enough
    expect(calls).toHaveLength(0);
  });

  it('run the sent query with scope from the user, never cached', async () => {
    const { tessera, calls, events } = setup();
    const first = await call(tessera, adhoc('admin'));
    expect(first.status).toBe(200);
    expect(first.body.results[0].frames[0].fields[0].values).toEqual([42]);
    await call(tessera, adhoc('admin', { scope: 'tenant-b' }));
    expect(calls.map((c) => [c.query.sql, c.ctx.scope])).toEqual([['SELECT 2', 'tenant-a'], ['SELECT 2', 'tenant-a']]);
    expect(events[0]).toMatchObject({ adhoc: true, dashboardUid: '', panelId: 0, userId: 'u-admin', datasource: 'db' });
    expect(JSON.stringify(events)).not.toContain('SELECT 2');
  });

  it('still validate variables against the sent definitions', async () => {
    const { tessera, calls } = setup();
    const variables = [{ name: 'env', type: 'custom', options: ['prod', 'staging'] }];
    const ok = await call(tessera, adhoc('admin', { variables, vars: { env: 'staging' } }));
    expect(ok.status).toBe(200);
    expect(calls[0]!.ctx.vars.env).toEqual({ kind: 'values', values: ['staging'], multi: false });
    expect((await call(tessera, adhoc('admin', { variables, vars: { env: "x' OR 1=1" } }))).status).toBe(400);
    expect((await call(tessera, adhoc('admin', { vars: { env: 'prod' } }))).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it('show driver errors to the author and refuse bad requests', async () => {
    const { tessera } = setup();
    const broken = await call(tessera, adhoc('admin', { targets: [{ refId: 'A', sql: 'BROKEN' }] }));
    expect(broken.body.results[0].error).toContain('secret_table');
    expect((await call(tessera, adhoc('admin', { datasource: 'nope' }))).status).toBe(400);
    expect((await call(tessera, adhoc('admin', { targets: [] }))).status).toBe(400);
    const many = Array.from({ length: 11 }, (_, i) => ({ refId: `R${i}`, sql: 'SELECT 1' }));
    expect((await call(tessera, adhoc('admin', { targets: many }))).status).toBe(400);
    expect((await call(tessera, adhoc('admin', { targets: [{ sql: 'SELECT 1' }] }))).status).toBe(400);
  });

  it('count toward the rate limit', async () => {
    const { tessera } = setup({ limits: { queriesPerMinute: 2 } });
    await call(tessera, adhoc('admin'));
    await call(tessera, adhoc('admin'));
    expect((await call(tessera, adhoc('admin'))).status).toBe(429);
  });
});

describe('datasources', () => {
  const pgBody = { type: 'fake', name: 'Main', config: { host: 'db1' }, secrets: { password: 'right' } };

  it('are created by admins, with secrets kept out of every response', async () => {
    const { tessera, dsStore } = setup();
    const res = await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody));
    expect(res.status).toBe(201);
    expect(res.body.datasource).toMatchObject({ id: 'main', secretFields: ['password'], config: { host: 'db1' } });
    expect(dsStore.raw.get('main')!.secrets).toEqual({ password: 'right' });

    const admin = await call(tessera, req('GET', '/datasources', 'admin'));
    expect(admin.body.canManage).toBe(true);
    expect(admin.body.datasources).toEqual([
      { id: 'db', type: 'fake', name: 'db', source: 'config' },
      expect.objectContaining({ id: 'main', config: { host: 'db1' }, secretFields: ['password'], source: 'store' }),
    ]);
    expect(admin.body.plugins).toEqual([{ type: 'fake', configSchema: { type: 'object' }, querySchema: { type: 'object' }, secretFields: ['password'] }]);
    const editor = await call(tessera, req('GET', '/datasources', 'editor'));
    expect(editor.body.datasources[1]).toEqual({ id: 'main', type: 'fake', name: 'Main', source: 'store' });
    expect(JSON.stringify([res.body, admin.body, editor.body])).not.toContain('right');
  });

  it('are used by saved dashboards with secrets merged into the plugin config', async () => {
    const { tessera, calls } = setup();
    await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody));
    const d = base('stored', { panels: [{ ...base().panels[0]!, datasource: 'main' }] });
    expect((await call(tessera, req('PUT', '/dashboards/stored', 'admin', { dashboard: d, expectedVersion: 0 }))).status).toBe(201);
    const q = await call(tessera, req('POST', '/query', 'admin', { dashboardUid: 'stored', panelId: 1 }));
    expect(q.body.results[0].frames).toBeDefined();
    expect(calls[0]!.config).toEqual({ host: 'db1', password: 'right' });
  });

  it('reconnect after an edit, keeping an unsent secret', async () => {
    const { tessera, calls, disposed } = setup();
    await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody));
    const adhoc = () => call(tessera, req('POST', '/query/adhoc', 'admin', { datasource: 'main', targets: [{ refId: 'A', sql: 'SELECT 1' }] }));
    await adhoc();
    await call(tessera, req('PUT', '/datasources/main', 'admin', { type: 'fake', name: 'Main', config: { host: 'db2' } }));
    expect(disposed).toEqual([{ host: 'db1', password: 'right' }]);
    await adhoc();
    expect(calls.map((c) => c.config)).toEqual([{ host: 'db1', password: 'right' }, { host: 'db2', password: 'right' }]);
  });

  it('refuse secrets in config, unknown secrets, unknown types, and edits to config datasources', async () => {
    const { tessera } = setup();
    const put = (body: unknown, id = 'main') => call(tessera, req('PUT', `/datasources/${id}`, 'admin', body));
    expect((await put({ ...pgBody, config: { host: 'x', password: 'p' } })).body.error).toBe('Send "password" in secrets, not config');
    expect((await put({ ...pgBody, secrets: { token: 't' } })).status).toBe(400);
    expect((await put({ ...pgBody, type: 'oracle' })).status).toBe(400);
    expect((await put({ ...pgBody, name: '' })).status).toBe(400);
    expect((await put(pgBody, 'db')).status).toBe(400);
    expect((await call(tessera, req('DELETE', '/datasources/db', 'admin'))).status).toBe(400);
  });

  it('need datasource.manage to change or test', async () => {
    const { tessera, dsStore } = setup();
    expect((await call(tessera, req('PUT', '/datasources/main', 'editor', pgBody))).status).toBe(403);
    expect((await call(tessera, req('POST', '/datasources/test', 'editor', pgBody))).status).toBe(403);
    expect((await call(tessera, req('GET', '/datasources', 'viewer'))).status).toBe(403);
    expect(dsStore.raw.size).toBe(0);
  });

  it('cannot be deleted while a dashboard uses them', async () => {
    const { tessera } = setup();
    await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody));
    const d = base('uses', { variables: [{ name: 'team', type: 'query', datasource: 'main', query: { sql: 'SELECT team' } }] });
    await call(tessera, req('PUT', '/dashboards/uses', 'admin', { dashboard: d, expectedVersion: 0 }));
    expect(await call(tessera, req('DELETE', '/datasources/main', 'admin'))).toMatchObject({ status: 409, body: { dashboards: ['uses'] } });
    await call(tessera, req('DELETE', '/dashboards/uses', 'admin'));
    expect((await call(tessera, req('DELETE', '/datasources/main', 'admin'))).status).toBe(200);
    expect((await call(tessera, req('DELETE', '/datasources/main', 'admin'))).status).toBe(404);
  });

  it('test saved and unsaved settings, filling in the stored secret', async () => {
    const { tessera, disposed } = setup();
    const test = (body: unknown) => call(tessera, req('POST', '/datasources/test', 'admin', body));
    expect((await test({ type: 'fake', config: {}, secrets: { password: 'wrong' } })).body).toEqual({ ok: false, message: 'Bad password' });
    expect(disposed).toHaveLength(1); // unsaved settings get a throwaway instance
    await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody));
    expect((await test({ id: 'main' })).body.ok).toBe(true);
    expect((await test({ id: 'main', type: 'fake', config: { host: 'db9' } })).body.ok).toBe(true);
    expect((await test({ id: 'main', type: 'fake', config: {}, secrets: { password: null } })).body.ok).toBe(false);
    expect((await test({ id: 'nope' })).status).toBe(404);
  });

  it('are fixed when no datasource store is configured', async () => {
    const { tessera } = setup({ datasourceStore: undefined });
    expect((await call(tessera, req('PUT', '/datasources/main', 'admin', pgBody))).status).toBe(405);
    expect((await call(tessera, req('GET', '/datasources', 'admin'))).body.canManage).toBe(false);
  });
});

describe('editor support', () => {
  it('tells the UI whether this user can save and preview', async () => {
    const { tessera } = setup();
    expect((await call(tessera, req('GET', '/dashboards/ops', 'admin'))).body).toMatchObject({ canEdit: true, canSave: true, canPreview: true });
    expect((await call(tessera, req('GET', '/dashboards/ops', 'editor'))).body).toMatchObject({ canEdit: true, canSave: true, canPreview: false });
    expect((await call(tessera, req('GET', '/dashboards/ops', 'viewer'))).body).toMatchObject({ canEdit: false, canSave: false, canPreview: false });
    const ro = setup({ store: memoryStore([base()]) });
    expect((await call(ro.tessera, req('GET', '/dashboards/ops', 'admin'))).body).toMatchObject({ canEdit: true, canSave: false });
    // The list says whether a "New dashboard" button makes sense.
    expect((await call(tessera, req('GET', '/dashboards', 'editor'))).body.canCreate).toBe(true);
    expect((await call(tessera, req('GET', '/dashboards', 'viewer'))).body.canCreate).toBe(false);
    expect((await call(ro.tessera, req('GET', '/dashboards', 'admin'))).body.canCreate).toBe(false);
  });

  it('memoryStore can be writable, with versions and conflicts', async () => {
    const { tessera } = setup({ store: memoryStore([base()], { writable: true }) });
    const saved = await call(tessera, req('PUT', '/dashboards/ops', 'editor', { dashboard: { ...base(), title: 'Two' }, expectedVersion: 1, message: 'rename' }));
    expect(saved).toMatchObject({ status: 200, body: { dashboard: { title: 'Two', version: 2 } } });
    expect((await call(tessera, req('PUT', '/dashboards/ops', 'admin', { dashboard: base(), expectedVersion: 1 }))).status).toBe(409);
    const list = await call(tessera, req('GET', '/dashboards/ops/versions', 'editor'));
    expect(list.body.versions.map((v: DashboardVersionInfo) => [v.version, v.message])).toEqual([[2, 'rename'], [1, null]]);
    expect((await call(tessera, req('GET', '/dashboards/ops/versions/1', 'editor'))).body.dashboard.title).toBe('Ops');
  });

  it('opens a dashboard whose variable query fails, with the error, so editors can fix it', async () => {
    const vars = [
      { name: 'team', type: 'query' as const, datasource: 'db', query: { sql: 'SELECT team' } },
      { name: 'broken', type: 'query' as const, datasource: 'db', query: { sql: 'BROKEN' } },
    ];
    const { tessera } = setup({ store: writableStore([base('ops', { variables: vars })]) });
    const ed = await call(tessera, req('GET', '/dashboards/ops', 'editor'));
    expect(ed).toMatchObject({ status: 200, body: { variableOptions: { team: ['red', 'blue'], broken: [] }, variableErrors: { broken: 'relation "secret_table" does not exist' } } });
    // Viewers get a reference, not the driver message.
    const vw = await call(tessera, req('GET', '/dashboards/ops', 'viewer'));
    expect(vw.status).toBe(200);
    expect(vw.body.variableErrors.broken).toMatch(/^Query failed \(ref /);
  });

  it('serves table and column names for autocomplete to query.adhoc users only', async () => {
    const { tessera } = setup();
    expect(await call(tessera, req('GET', '/datasources/db/schema', 'admin'))).toMatchObject({
      status: 200, body: { supported: true, tables: [{ name: 'orders', columns: [{ name: 'id', type: 'integer' }] }] },
    });
    expect((await call(tessera, req('GET', '/datasources/db/schema', 'editor'))).status).toBe(403);
    expect((await call(tessera, req('GET', '/datasources/nope/schema', 'admin'))).status).toBe(404);
  });
});

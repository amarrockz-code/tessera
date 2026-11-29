import { describe, expect, it, vi } from 'vitest';
import type { Dashboard, DataFrame } from '@tesserajs/core';
import { createTessera, memoryStore, type QueryEvent, type TesseraConfig, type TesseraUser } from './handler.js';
import { SafeQueryError, type DatasourcePlugin, type QueryContext } from './plugin.js';

const ORIGIN = 'http://host.test';

const dashboard: Dashboard = {
  uid: 'ops',
  title: 'Ops',
  schemaVersion: 1,
  time: { from: 'now-6h', to: 'now' },
  variables: [
    { name: 'env', type: 'custom', options: ['prod', 'staging'], default: 'prod' },
    { name: 'team', type: 'query', datasource: 'db', query: { sql: 'SELECT team' } },
  ],
  panels: [
    { id: 1, type: 'stat', title: 'Count', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A', sql: 'SELECT 1' }] },
    { id: 2, type: 'stat', title: 'Broken', gridPos: { x: 6, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A', sql: 'BROKEN' }] },
    { id: 3, type: 'stat', title: 'Safe error', gridPos: { x: 12, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A', sql: 'SAFE' }] },
    { id: 4, type: 'stat', title: 'Slow', gridPos: { x: 18, y: 0, w: 6, h: 4 }, datasource: 'db', targets: [{ refId: 'A', sql: 'SLOW' }] },
  ],
  access: { viewers: [{ role: 'viewer' }] },
};
const secret: Dashboard = { ...dashboard, uid: 'secret', title: 'Secret', access: { viewers: [{ user: 'u-boss' }] } };

const users: Record<string, TesseraUser> = {
  admin: { id: 'u-admin', roles: ['superadmin'] },
  viewer: { id: 'u-viewer', roles: ['viewer'], scope: 'tenant-1' },
  viewer2: { id: 'u-viewer2', roles: ['viewer'], scope: 'tenant-2' },
  guest: { id: 'u-guest', roles: ['guest'] },
  analyst: { id: 'u-analyst', roles: ['analyst'] },
};

function setup(overrides: Partial<TesseraConfig> = {}) {
  const calls: Array<{ query: Record<string, unknown>; ctx: QueryContext }> = [];
  let release: (() => void) | undefined;
  const plugin: DatasourcePlugin<unknown, Record<string, unknown>> = {
    type: 'fake',
    configSchema: {},
    querySchema: {},
    secretFields: [],
    create: () => ({
      async query(query, ctx) {
        calls.push({ query, ctx });
        if (query.sql === 'SELECT team') return [frame(['red', 'blue'])];
        if (query.sql === 'BROKEN') throw new Error('relation "secret_table" does not exist');
        if (query.sql === 'SAFE') throw new SafeQueryError('Row limit reached');
        if (query.sql === 'SLOW') {
          await new Promise<void>((resolve, reject) => {
            release = resolve;
            ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
          });
        }
        return [frame([42])];
      },
      testConnection: async () => ({ ok: true, message: 'ok' }),
      dispose: async () => {},
    }),
  };
  const onError = vi.fn();
  const events: QueryEvent[] = [];
  const tessera = createTessera({
    basePath: '/api/tessera',
    store: memoryStore([dashboard, secret]),
    datasources: { db: { plugin, config: {} } },
    currentUser: (req) => users[req.headers.get('x-user') ?? ''] ?? null,
    onError,
    onQuery: (e) => events.push(e),
    ...overrides,
  });
  const panelCalls = () => calls.filter((c) => c.query.sql !== 'SELECT team');
  return { tessera, calls, panelCalls, onError, events, release: () => release?.() };
}

function frame(values: unknown[]): DataFrame {
  return { fields: [{ name: 'v', type: typeof values[0] === 'number' ? 'number' : 'string', values }] } as DataFrame;
}

const get = (path: string, user?: string) =>
  new Request(ORIGIN + '/api/tessera' + path, { headers: user ? { 'x-user': user } : {} });

const query = (user: string, body: Record<string, unknown>, init: { origin?: string; signal?: AbortSignal } = {}) =>
  new Request(ORIGIN + '/api/tessera/query', {
    method: 'POST',
    headers: { 'x-user': user, 'content-type': 'application/json', ...(init.origin ? { origin: init.origin } : {}) },
    body: JSON.stringify({ dashboardUid: 'ops', panelId: 1, ...body }),
    signal: init.signal,
  });

async function call(t: ReturnType<typeof setup>['tessera'], req: Request) {
  const res = await t.handle(req);
  return { status: res.status, body: (await res.json()) as any };
}

describe('access', () => {
  it('401 without a user, 404 outside the base path or for unknown routes', async () => {
    const { tessera } = setup();
    expect((await call(tessera, get('/dashboards'))).status).toBe(401);
    expect((await call(tessera, new Request(ORIGIN + '/other', { headers: { 'x-user': 'admin' } }))).status).toBe(404);
    expect((await call(tessera, get('/nope', 'admin'))).status).toBe(404);
  });

  it('lists only dashboards the user may view; editors see all', async () => {
    const { tessera } = setup();
    expect((await call(tessera, get('/dashboards', 'viewer'))).body.dashboards).toEqual([{ uid: 'ops', title: 'Ops' }]);
    expect((await call(tessera, get('/dashboards', 'admin'))).body.dashboards).toHaveLength(2);
    expect((await call(tessera, get('/dashboards', 'guest'))).body.dashboards).toEqual([]);
  });

  it('403 for users not on the access list, for reads and queries', async () => {
    const { tessera, panelCalls } = setup();
    expect((await call(tessera, get('/dashboards/ops', 'guest'))).status).toBe(403);
    expect((await call(tessera, get('/dashboards/secret', 'viewer'))).status).toBe(403);
    expect((await call(tessera, query('guest', {}))).status).toBe(403);
    expect(panelCalls()).toHaveLength(0);
  });

  it('strips query text, datasource ids and the access list for viewers', async () => {
    const { tessera } = setup();
    const { body } = await call(tessera, get('/dashboards/ops', 'viewer'));
    expect(body.canEdit).toBe(false);
    expect(body.dashboard.access).toBeUndefined();
    expect(JSON.stringify(body.dashboard)).not.toMatch(/SELECT|BROKEN|"db"/);
    expect(body.dashboard.panels[0].targets).toEqual([{ refId: 'A' }]);
    expect(body.variableOptions).toEqual({ team: ['red', 'blue'] });

    const admin = await call(tessera, get('/dashboards/ops', 'admin'));
    expect(admin.body.canEdit).toBe(true);
    expect(admin.body.dashboard.panels[0].targets[0].sql).toBe('SELECT 1');
  });

  it('uses the configured permission map', async () => {
    const { tessera } = setup({ permissions: { 'dashboard.view': ['viewer'], 'dashboard.edit': ['analyst'] } });
    expect((await call(tessera, get('/dashboards/secret', 'analyst'))).body.canEdit).toBe(true);
    expect((await call(tessera, get('/dashboards/secret', 'admin'))).status).toBe(403);
  });

  it('an authorize hook replaces the map and must return true exactly', async () => {
    const { tessera } = setup({ authorize: (u, p) => (u.id === 'u-guest' && p === 'dashboard.view' ? true : ('yes' as never)) });
    expect((await call(tessera, get('/dashboards', 'admin'))).body.dashboards).toEqual([]);
    expect((await call(tessera, get('/dashboards', 'guest'))).body.dashboards).toEqual([]); // view, but not on any list
  });
});

describe('/query', () => {
  it('runs the saved target, ignoring any query in the body', async () => {
    const { tessera, panelCalls } = setup();
    const { status, body } = await call(tessera, query('viewer', { targets: [{ refId: 'A', sql: 'DROP TABLE x' }], sql: 'DROP' }));
    expect(status).toBe(200);
    expect(body.results).toEqual([{ refId: 'A', frames: [frame([42])] }]);
    expect(panelCalls().map((c) => c.query.sql)).toEqual(['SELECT 1']);
  });

  it('takes scope from the user, never the body', async () => {
    const { tessera, panelCalls } = setup();
    expect((await call(tessera, query('viewer', { vars: { __scope: 'tenant-2' } }))).status).toBe(400);
    await call(tessera, query('viewer', { scope: 'tenant-2' }));
    expect(panelCalls()[0]!.ctx.scope).toBe('tenant-1');
  });

  it('400 for bad bodies, unknown variables, values outside the options and bad time ranges', async () => {
    const { tessera } = setup();
    const bad = (body: Record<string, unknown>) => call(tessera, query('viewer', body)).then((r) => r.status);
    expect(await bad({ panelId: '1' })).toBe(400);
    expect(await bad({ vars: { nope: 'x' } })).toBe(400);
    expect(await bad({ vars: { env: "prod' OR 1=1" } })).toBe(400);
    expect(await bad({ vars: { team: 'green' } })).toBe(400);
    expect(await bad({ timeRange: { from: 'now', to: 'now-1h' } })).toBe(400);
    expect((await call(tessera, query('viewer', { panelId: 99 }))).status).toBe(404);
  });

  it('shows driver errors to editors only; viewers get a reference', async () => {
    const { tessera, onError } = setup();
    const viewer = await call(tessera, query('viewer', { panelId: 2 }));
    expect(viewer.body.results[0].error).toMatch(/^Query failed \(ref [0-9a-f]{8}\)$/);
    expect(JSON.stringify(viewer.body)).not.toContain('secret_table');
    expect(onError).toHaveBeenCalledTimes(1);
    const admin = await call(tessera, query('admin', { panelId: 2 }));
    expect(admin.body.results[0].error).toContain('secret_table');
  });

  it('shows SafeQueryError messages to everyone', async () => {
    const { tessera } = setup();
    expect((await call(tessera, query('viewer', { panelId: 3 }))).body.results[0].error).toBe('Row limit reached');
  });

  it('refuses POSTs from other origins unless allowed', async () => {
    const { tessera } = setup({ allowedOrigins: ['http://trusted.test'] });
    expect((await call(tessera, query('viewer', {}, { origin: 'http://evil.test' }))).status).toBe(403);
    expect((await call(tessera, query('viewer', {}, { origin: ORIGIN }))).status).toBe(200);
    expect((await call(tessera, query('viewer', {}, { origin: 'http://trusted.test' }))).status).toBe(200);
  });

  it('rate limits per user', async () => {
    const { tessera } = setup({ limits: { queriesPerMinute: 2 } });
    expect((await call(tessera, query('viewer', {}))).status).toBe(200);
    expect((await call(tessera, query('viewer', {}))).status).toBe(200);
    expect((await call(tessera, query('viewer', {}))).status).toBe(429);
    expect((await call(tessera, query('viewer2', {}))).status).toBe(200);
  });

  it('reports each target to onQuery without query text', async () => {
    const { tessera, events } = setup();
    await call(tessera, query('viewer', {}));
    await call(tessera, query('viewer', {}));
    await call(tessera, query('viewer', { panelId: 2 }));
    expect(events.map((e) => [e.userId, e.panelId, e.cached, e.rows, e.error !== undefined])).toEqual([
      ['u-viewer', 1, false, 1, false],
      ['u-viewer', 1, true, 1, false],
      ['u-viewer', 2, false, 0, true],
    ]);
    expect(JSON.stringify(events)).not.toContain('SELECT');
  });
});

describe('cache', () => {
  it('reuses results for the same query, variables and scope', async () => {
    const { tessera, panelCalls } = setup();
    await call(tessera, query('viewer', {}));
    await call(tessera, query('viewer', {}));
    expect(panelCalls()).toHaveLength(1);
  });

  it('keeps scopes and variable values apart', async () => {
    const { tessera, panelCalls } = setup();
    await call(tessera, query('viewer', {}));
    await call(tessera, query('viewer2', {}));
    await call(tessera, query('viewer', { vars: { env: 'staging' } }));
    expect(panelCalls().map((c) => [c.ctx.scope, (c.ctx.vars.env as { values: unknown[] }).values])).toEqual([
      ['tenant-1', ['prod']],
      ['tenant-2', ['prod']],
      ['tenant-1', ['staging']],
    ]);
  });

  it('does not cache errors', async () => {
    const { tessera, panelCalls } = setup();
    await call(tessera, query('viewer', { panelId: 2 }));
    await call(tessera, query('viewer', { panelId: 2 }));
    expect(panelCalls()).toHaveLength(2);
  });

  it('ttlMs 0 stores nothing', async () => {
    const { tessera, panelCalls } = setup({ cache: { ttlMs: 0 } });
    await call(tessera, query('viewer', {}));
    await call(tessera, query('viewer', {}));
    expect(panelCalls()).toHaveLength(2);
  });

  it('shares one call between concurrent requests', async () => {
    const { tessera, panelCalls, release } = setup();
    const a = call(tessera, query('viewer', { panelId: 4 }));
    const b = call(tessera, query('viewer', { panelId: 4 }));
    await vi.waitFor(() => expect(panelCalls()).toHaveLength(1));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra.body.results[0].frames).toEqual([frame([42])]);
    expect(rb.body.results[0].frames).toEqual([frame([42])]);
    expect(panelCalls()).toHaveLength(1);
  });

  it('cancels a shared call only when every waiter has gone', async () => {
    const { tessera, panelCalls, release } = setup();
    const c1 = new AbortController();
    const c2 = new AbortController();
    const a = call(tessera, query('viewer', { panelId: 4 }, { signal: c1.signal }));
    const b = call(tessera, query('viewer', { panelId: 4 }, { signal: c2.signal }));
    await vi.waitFor(() => expect(panelCalls()).toHaveLength(1));
    const dbSignal = panelCalls()[0]!.ctx.signal;

    c1.abort();
    expect((await a).body.results[0].error).toBe('Query cancelled');
    expect(dbSignal.aborted).toBe(false);

    c2.abort();
    expect((await b).body.results[0].error).toBe('Query cancelled');
    expect(dbSignal.aborted).toBe(true);
    release();

    // A later request starts a fresh call instead of joining the cancelled one.
    const c = call(tessera, query('viewer', { panelId: 4 }));
    await vi.waitFor(() => expect(panelCalls()).toHaveLength(2));
    release();
    expect((await c).body.results[0].frames).toEqual([frame([42])]);
  });
});

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createKeyring, generateSecretKey } from '@tesserajs/server';
import { createApp, type TesseraApp } from './app.js';
import { hashPassword } from './password.js';
import { userStore } from './users.js';

/**
 * The app over a real Postgres (TESSERA_TEST_PG_URL) in a throwaway schema it drops afterwards.
 * Skipped when unset.
 */
const url = process.env.TESSERA_TEST_PG_URL;
const schema = `tessera_app_test_${Math.random().toString(36).slice(2, 8)}`;
const ORIGIN = 'http://app.test';

describe.skipIf(!url)('standalone app (live)', () => {
  const pool = new pg.Pool({ connectionString: url, max: 6 });
  const lines: string[] = [];
  let app: TesseraApp;

  async function call(path: string, init: { method?: string; body?: unknown; cookie?: string; origin?: string } = {}) {
    const method = init.method ?? (init.body === undefined ? 'GET' : 'POST');
    const headers = new Headers();
    if (init.cookie) headers.set('cookie', init.cookie);
    if (method !== 'GET') headers.set('origin', init.origin ?? ORIGIN);
    if (init.body !== undefined) headers.set('content-type', 'application/json');
    const res = await app.handle(new Request(ORIGIN + path, { method, headers, ...(init.body !== undefined && { body: JSON.stringify(init.body) }) }));
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { text };
    }
    const cookie = /^tessera_session=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
    return { status: res.status, body, headers: res.headers, cookie: cookie ? `tessera_session=${cookie[1]}` : undefined };
  }

  let admin = '';

  /** grafana.com, as the import sees it: dashboard 42 exists, 404 for others, 13 can't be reached. */
  const fetched: string[] = [];
  const grafanaStub = (async (input: string | URL | Request) => {
    const u = String(input);
    fetched.push(u);
    if (u.includes('/13/')) throw new TypeError('fetch failed');
    if (!u.includes('/42/')) return new Response('not found', { status: 404 });
    return Response.json({
      title: 'From grafana.com', uid: 'gnet-42', schemaVersion: 39,
      __inputs: [{ name: 'DS_PROMETHEUS', label: 'Prometheus', type: 'datasource', pluginId: 'prometheus' }],
      panels: [{ type: 'stat', title: 'Up', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: { type: 'prometheus', uid: '${DS_PROMETHEUS}' }, targets: [{ refId: 'A', expr: 'sum(up)' }] },
        { type: 'text', title: 'Note', gridPos: { x: 6, y: 0, w: 6, h: 4 } }],
    });
  }) as typeof fetch;

  beforeAll(async () => {
    app = await createApp({ pool, schema, setupCode: 'TEST-CODE', keyring: createKeyring(`k1:${generateSecretKey()}`), fetch: grafanaStub, log: (l) => lines.push(l) });
  });
  afterAll(async () => {
    await app?.close();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('starts with setup needed and logs the setup code', async () => {
    expect(lines.join('\n')).toContain('setup code TEST-CODE');
    expect((await call('/api/health')).body).toEqual({ ok: true, migrations: { store: 1, app: 2 } });
    expect((await call('/api/session')).body).toEqual({ user: null, setupNeeded: true, datasources: true });
    expect((await call('/tessera/dashboards')).status).toBe(401);
  });

  it('creates the first admin only with the setup code, and only once', async () => {
    const good = { code: 'test-code', name: 'Ada', email: 'Ada@Example.com', password: 'correct horse battery' };
    expect((await call('/api/setup', { body: { ...good, code: 'WRONG-ONE' } })).status).toBe(403);
    expect((await call('/api/setup', { body: { ...good, password: 'short' } })).body.error).toMatch(/at least 10/);
    expect((await call('/api/setup', { body: { ...good, email: 'nope' } })).status).toBe(400);

    const done = await call('/api/setup', { body: good });
    expect(done.status).toBe(201);
    expect(done.body.user).toMatchObject({ name: 'Ada', email: 'Ada@Example.com', role: 'admin' });
    expect(done.headers.get('set-cookie')).toMatch(/HttpOnly; SameSite=Lax; Max-Age=1209600$/);
    admin = done.cookie!;

    expect((await call('/api/setup', { body: good })).status).toBe(409);
    expect((await call('/api/session')).body.setupNeeded).toBe(false);
    expect((await call('/api/session', { cookie: admin })).body.user).toMatchObject({ role: 'admin' });
  });

  it('keeps no session token in the database, only its hash', async () => {
    const token = admin.split('=')[1]!;
    const { rows } = await pool.query(`SELECT id FROM "${schema}".sessions`);
    expect(rows.length).toBe(1);
    expect(rows[0].id).not.toContain(token);
    expect(rows[0].id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('signs in with any email case, refuses wrong passwords alike for unknown emails', async () => {
    const wrong = await call('/api/login', { body: { email: 'ada@example.com', password: 'not the password' } });
    const unknown = await call('/api/login', { body: { email: 'bob@example.com', password: 'not the password' } });
    expect([wrong.status, wrong.body.error]).toEqual([401, 'Wrong email or password']);
    expect([unknown.status, unknown.body.error]).toEqual([401, 'Wrong email or password']);

    const ok = await call('/api/login', { body: { email: 'ADA@example.com', password: 'correct horse battery' } });
    expect(ok.status).toBe(200);
    expect((await call('/api/session', { cookie: ok.cookie })).body.user).toMatchObject({ name: 'Ada' });

    const out = await call('/api/logout', { body: {}, cookie: ok.cookie });
    expect(out.headers.get('set-cookie')).toMatch(/^tessera_session=; .*Max-Age=0/);
    expect((await call('/api/session', { cookie: ok.cookie })).body.user).toBeNull();
  });

  it('blocks an email after 10 failed sign-ins, even with the right password', async () => {
    const body = { email: 'limit@example.com', password: 'wrong password!' };
    for (let i = 0; i < 10; i++) expect((await call('/api/login', { body })).status).toBe(401);
    expect((await call('/api/login', { body })).status).toBe(429);
    // Other emails are not affected.
    expect((await call('/api/login', { body: { email: 'ada@example.com', password: 'correct horse battery' } })).status).toBe(200);
  });

  it('changes the password and signs out the other sessions', async () => {
    const other = (await call('/api/login', { body: { email: 'ada@example.com', password: 'correct horse battery' } })).cookie;
    expect((await call('/api/password', { cookie: admin, body: { current: 'wrong', next: 'a new long password' } })).status).toBe(403);
    expect((await call('/api/password', { cookie: admin, body: { current: 'correct horse battery', next: 'short' } })).status).toBe(400);
    expect((await call('/api/password', { body: { current: 'x', next: 'y' } })).status).toBe(401);

    const changed = await call('/api/password', { cookie: admin, body: { current: 'correct horse battery', next: 'a new long password' } });
    expect(changed.status).toBe(200);
    expect((await call('/api/session', { cookie: admin })).body.user).not.toBeNull();
    expect((await call('/api/session', { cookie: other })).body.user).toBeNull();
    expect((await call('/api/login', { body: { email: 'ada@example.com', password: 'a new long password' } })).status).toBe(200);
  });

  it('maps roles onto Tessera permissions', async () => {
    const users = userStore(pool, schema, 14);
    await pool.query(`INSERT INTO "${schema}".users (id, email, name, password_hash, role) VALUES ('v1', 'viv@example.com', 'Viv', $1, 'viewer')`, [
      await hashPassword('viewer password'),
    ]);
    const viewer = `tessera_session=${await users.createSession('v1')}`;

    expect((await call('/tessera/dashboards', { cookie: admin })).body).toMatchObject({ canCreate: true });
    expect((await call('/tessera/dashboards', { cookie: viewer })).body).toMatchObject({ canCreate: false });
    const adhoc = { datasource: 'x', targets: [{ refId: 'A' }], timeRange: { from: 'now-1h', to: 'now' }, variables: [], vars: {} };
    expect((await call('/tessera/query/adhoc', { cookie: viewer, body: adhoc })).status).toBe(403);
    expect((await call('/tessera/datasources', { cookie: viewer })).status).toBe(403);
    expect((await call('/tessera/datasources', { cookie: admin })).body).toMatchObject({ canManage: true });

    // A disabled account's sessions stop working at once.
    await pool.query(`UPDATE "${schema}".users SET disabled = true WHERE id = 'v1'`);
    expect((await call('/tessera/dashboards', { cookie: viewer })).status).toBe(401);
  });

  it('refuses cross-origin posts', async () => {
    const res = await call('/api/login', { body: { email: 'ada@example.com', password: 'a new long password' }, origin: 'https://evil.test' });
    expect(res.status).toBe(403);
  });

  it('serves the page for app paths, files from public, and nothing outside it', async () => {
    for (const p of ['/', '/profile', '/d/some-uid']) {
      const res = await call(p);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/html/);
      expect(res.body.text).toContain('<tessera-app>');
    }
    expect((await call('/app.css')).headers.get('content-type')).toMatch(/text\/css/);
    expect((await call('/..%2fpackage.json')).status).toBe(404);
    expect((await call('/ui/../../package.json')).status).toBe(404);
    const res = await call('/');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  const newDashboard = (uid: string, title = uid) => ({
    dashboard: { uid, title, schemaVersion: 1, time: { from: 'now-6h', to: 'now' }, variables: [], panels: [], access: { viewers: [{ role: 'viewer' }] } },
    expectedVersion: 0,
  });

  describe('user administration', () => {
    let editorId = '';
    let editorCookie = '';

    it('lets only admins list and add users, with checked input', async () => {
      expect((await call('/api/users')).status).toBe(401);
      const listed = await call('/api/users', { cookie: admin });
      expect((listed.body.users as Array<{ email: string }>).map((u) => u.email)).toContain('Ada@Example.com');

      const bad = { email: 'ed@example.com', name: 'Ed', role: 'owner', password: 'editor password' };
      expect((await call('/api/users', { cookie: admin, body: bad })).status).toBe(400);
      expect((await call('/api/users', { cookie: admin, body: { ...bad, role: 'editor', password: 'short' } })).status).toBe(400);
      const made = await call('/api/users', { cookie: admin, body: { ...bad, role: 'editor' } });
      expect(made.status).toBe(201);
      editorId = (made.body.user as { id: string }).id;
      expect((await call('/api/users', { cookie: admin, body: { ...bad, email: 'ED@example.com', role: 'viewer' } })).status).toBe(409);

      editorCookie = (await call('/api/login', { body: { email: 'ed@example.com', password: 'editor password' } })).cookie!;
      expect((await call('/api/users', { cookie: editorCookie })).status).toBe(403);
      expect((await call('/api/users', { cookie: editorCookie, body: { ...bad, email: 'x@example.com', role: 'admin' } })).status).toBe(403);
      // Editors may list people for access lists, without disabled accounts.
      const people = (await call('/api/people', { cookie: editorCookie })).body.people as Array<{ email: string }>;
      expect(people.map((p) => p.email)).toContain('ed@example.com');
      expect(people.map((p) => p.email)).not.toContain('viv@example.com');
    });

    it('changes roles, never lets an admin demote or disable themselves', async () => {
      const adminId = ((await call('/api/session', { cookie: admin })).body.user as { id: string }).id;
      expect((await call(`/api/users/${adminId}`, { method: 'PATCH', cookie: admin, body: { role: 'viewer' } })).status).toBe(409);
      expect((await call(`/api/users/${adminId}`, { method: 'PATCH', cookie: admin, body: { disabled: true } })).status).toBe(409);
      expect((await call(`/api/users/${adminId}`, { method: 'PATCH', cookie: admin, body: { name: 'Ada L.' } })).body.user).toMatchObject({ name: 'Ada L.' });

      const demoted = await call(`/api/users/${editorId}`, { method: 'PATCH', cookie: admin, body: { role: 'viewer' } });
      expect(demoted.body.user).toMatchObject({ role: 'viewer' });
      // The new role applies to the session at once.
      expect((await call('/tessera/dashboards', { cookie: editorCookie })).body).toMatchObject({ canCreate: false });
      await call(`/api/users/${editorId}`, { method: 'PATCH', cookie: admin, body: { role: 'editor' } });
      expect((await call('/api/users/nope', { method: 'PATCH', cookie: admin, body: { role: 'editor' } })).status).toBe(404);
    });

    it('resetting a password or disabling an account ends that user\'s sessions', async () => {
      const reset = await call(`/api/users/${editorId}/password`, { cookie: admin, body: { password: 'reset by admin' } });
      expect(reset.status).toBe(200);
      expect((await call('/api/session', { cookie: editorCookie })).body.user).toBeNull();
      editorCookie = (await call('/api/login', { body: { email: 'ed@example.com', password: 'reset by admin' } })).cookie!;

      await call(`/api/users/${editorId}`, { method: 'PATCH', cookie: admin, body: { disabled: true } });
      expect((await call('/api/session', { cookie: editorCookie })).body.user).toBeNull();
      expect((await call('/api/login', { body: { email: 'ed@example.com', password: 'reset by admin' } })).status).toBe(401);
      await call(`/api/users/${editorId}`, { method: 'PATCH', cookie: admin, body: { disabled: false } });
      expect((await call('/api/login', { body: { email: 'ed@example.com', password: 'reset by admin' } })).status).toBe(200);
    });
  });

  describe('folders, stars and recent views', () => {
    let folderId = '';

    it('creates, renames and deletes only empty folders; editors only', async () => {
      await call('/tessera/dashboards/sales', { method: 'PUT', cookie: admin, body: newDashboard('sales', 'Sales') });
      await call('/tessera/dashboards/ops', { method: 'PUT', cookie: admin, body: newDashboard('ops', 'Ops') });

      const made = await call('/api/folders', { cookie: admin, body: { title: 'Business' } });
      expect(made.status).toBe(201);
      folderId = (made.body.folder as { id: string }).id;
      expect((await call('/api/folders', { cookie: admin, body: { title: 'business' } })).status).toBe(409);
      expect((await call('/api/folders', { cookie: admin, body: { title: '  ' } })).status).toBe(400);
      expect((await call(`/api/folders/${folderId}`, { method: 'PATCH', cookie: admin, body: { title: 'Business KPIs' } })).body.folder).toMatchObject({ title: 'Business KPIs' });

      expect((await call('/api/dashboards/sales/folder', { method: 'PUT', cookie: admin, body: { folderId } })).status).toBe(200);
      expect((await call('/api/dashboards/nope/folder', { method: 'PUT', cookie: admin, body: { folderId } })).status).toBe(404);
      expect((await call('/api/dashboards/ops/folder', { method: 'PUT', cookie: admin, body: { folderId: 'nope' } })).status).toBe(404);
      expect((await call(`/api/folders/${folderId}`, { method: 'DELETE', cookie: admin })).status).toBe(409);

    });

    it('keeps stars and recent views per user, and drops them with the dashboard', async () => {
      expect((await call('/api/stars/sales', { method: 'PUT', cookie: admin })).status).toBe(200);
      expect((await call('/api/stars/nope', { method: 'PUT', cookie: admin })).status).toBe(404);
      await call('/api/recent/ops', { cookie: admin, body: {} });
      await call('/api/recent/sales', { cookie: admin, body: {} });
      let lib = (await call('/api/library', { cookie: admin })).body;
      expect(lib).toMatchObject({ starred: ['sales'], recent: ['sales', 'ops'], placement: { sales: folderId } });
      expect(lib.folders).toEqual([{ id: folderId, title: 'Business KPIs' }]);

      // Another user has their own stars.
      const ed = (await call('/api/login', { body: { email: 'ed@example.com', password: 'reset by admin' } })).cookie;
      expect((await call('/api/library', { cookie: ed })).body).toMatchObject({ starred: [], recent: [] });

      expect((await call('/tessera/dashboards/sales', { method: 'DELETE', cookie: admin })).status).toBe(200);
      lib = (await call('/api/library', { cookie: admin })).body;
      expect(lib).toMatchObject({ starred: [], recent: ['ops'], placement: {} });
      expect((await call(`/api/folders/${folderId}`, { method: 'DELETE', cookie: admin })).status).toBe(200);
    });

    it('keeps the 20 latest views', async () => {
      for (let i = 0; i < 22; i++) {
        await call(`/tessera/dashboards/r${i}`, { method: 'PUT', cookie: admin, body: newDashboard(`r${i}`) });
        await call(`/api/recent/r${i}`, { cookie: admin, body: {} });
      }
      const { rows } = await pool.query(`SELECT count(*)::int AS n FROM "${schema}".recent WHERE user_id = (SELECT id FROM "${schema}".users WHERE lower(email) = 'ada@example.com')`);
      expect(rows[0].n).toBe(20);
      expect(((await call('/api/library', { cookie: admin })).body.recent as string[]).slice(0, 2)).toEqual(['r21', 'r20']);
    });
  });

  describe('import', () => {
    it('lists templates for editors only', async () => {
      const res = await call('/api/templates', { cookie: admin });
      const templates = res.body.templates as Array<{ id: string; datasources: Array<{ type: string }>; panels: number }>;
      expect(templates.map((t) => t.id).sort()).toEqual(['mysql-tables', 'node-overview', 'postgres-health', 'prometheus-targets', 'redis-info']);
      expect(templates.find((t) => t.id === 'postgres-health')).toMatchObject({ datasources: [{ key: 'postgres', type: 'postgres' }], panels: 8 });
      const viewer = (await call('/api/login', { body: { email: 'ed@example.com', password: 'reset by admin' } })).cookie;
      await pool.query(`UPDATE "${schema}".users SET role = 'viewer' WHERE lower(email) = 'ed@example.com'`);
      expect((await call('/api/templates', { cookie: viewer })).status).toBe(403);
      expect((await call('/api/import', { cookie: viewer, body: { template: 'postgres-health' } })).status).toBe(403);
      await pool.query(`UPDATE "${schema}".users SET role = 'editor' WHERE lower(email) = 'ed@example.com'`);
    });

    it('prepares a template, then maps its datasource to one that exists', async () => {
      const saved = await call('/tessera/datasources/shopdb', { method: 'PUT', cookie: admin, body: { type: 'postgres', name: 'Shop DB', config: { host: 'localhost', database: 'shop', user: 'ro' }, secrets: { password: 'x' } } });
      expect(saved.status).toBe(201);
      const first = await call('/api/import', { cookie: admin, body: { template: 'postgres-health' } });
      expect(first.body).toMatchObject({ kind: 'template', source: { template: 'postgres-health' }, datasources: [{ key: 'postgres', type: 'postgres' }], warnings: [] });
      expect((first.body.dashboard as { panels: Array<{ datasource: string }> }).panels[0]!.datasource).toBe('postgres');

      const mapped = await call('/api/import', { cookie: admin, body: { template: 'postgres-health', datasources: { postgres: 'shopdb' } } });
      expect(new Set((mapped.body.dashboard as { panels: Array<{ datasource: string }> }).panels.map((p) => p.datasource))).toEqual(new Set(['shopdb']));
      // The result saves through Tessera's API like any dashboard.
      const put = await call('/tessera/dashboards/pg-health', { method: 'PUT', cookie: admin, body: { dashboard: { ...(mapped.body.dashboard as object), uid: 'pg-health' }, expectedVersion: 0 } });
      expect(put.status).toBe(201);

      const wrong = await call('/api/import', { cookie: admin, body: { template: 'postgres-health', datasources: { postgres: 'nope' } } });
      expect([wrong.status, wrong.body.error]).toEqual([400, 'Datasource "nope" for postgres does not exist']);
      expect((await call('/api/import', { cookie: admin, body: { template: 'nope' } })).status).toBe(404);
      expect((await call('/api/import', { cookie: admin, body: {} })).status).toBe(400);
    });

    it('converts Grafana and Tessera files', async () => {
      const g = await call('/api/import', { cookie: admin, body: { json: { dashboard: { title: 'G', schemaVersion: 30, templating: { list: [] }, panels: [
        { type: 'stat', title: 'S', gridPos: { x: 0, y: 0, w: 4, h: 3 }, datasource: 'Main', targets: [{ refId: 'A', rawSql: "SELECT 1 WHERE x = '$v'" }] }] }, meta: {} } } });
      expect(g.body).toMatchObject({ kind: 'grafana', datasources: [{ key: 'Main', label: 'Main' }] });
      expect((g.body.dashboard as { panels: Array<{ targets: unknown[] }> }).panels[0]!.targets).toEqual([{ refId: 'A', rawSql: 'SELECT 1 WHERE x = $v' }]);

      const t = await call('/api/import', { cookie: admin, body: { json: { ...newDashboard('x').dashboard, version: 7, panels: [
        { id: 1, type: 'stat', title: 'S', gridPos: { x: 0, y: 0, w: 4, h: 3 }, datasource: 'shopdb', targets: [{ refId: 'A', rawSql: 'SELECT 1' }] }] } } });
      expect(t.body).toMatchObject({ kind: 'tessera', datasources: [{ key: 'shopdb', label: 'shopdb (exists here)' }] });
      expect((t.body.dashboard as { version?: number }).version).toBeUndefined();

      const bad = await call('/api/import', { cookie: admin, body: { json: { uid: 'x', title: 'X', schemaVersion: 1, time: { from: 'now-1h', to: 'now' }, variables: [], panels: 'no' } } });
      expect([bad.status, bad.body.error]).toEqual([400, 'Not a dashboard Tessera can open: panels must be a list']);
    });

    it('downloads by grafana.com id, sending the JSON back so the second step does not download again', async () => {
      fetched.length = 0;
      const r = await call('/api/import', { cookie: admin, body: { grafanaId: 42 } });
      expect(fetched).toEqual(['https://grafana.com/api/dashboards/42/revisions/latest/download']);
      expect(r.body).toMatchObject({ kind: 'grafana', datasources: [{ key: 'DS_PROMETHEUS', type: 'prometheus', label: 'Prometheus' }], warnings: ['Text panels skipped: Tessera has no text panel'] });
      expect((r.body.source as { json: { title: string } }).json.title).toBe('From grafana.com');

      await call('/api/import', { cookie: admin, body: { grafanaId: '42', revision: 3 } });
      expect(fetched[1]).toBe('https://grafana.com/api/dashboards/42/revisions/3/download');
      expect((await call('/api/import', { cookie: admin, body: { grafanaId: 7 } })).body.error).toBe('grafana.com has no dashboard 7');
      expect((await call('/api/import', { cookie: admin, body: { grafanaId: 13 } })).status).toBe(502);
      expect((await call('/api/import', { cookie: admin, body: { grafanaId: 'x' } })).status).toBe(400);
      expect((await call('/api/import', { cookie: admin, body: { grafanaId: 42, revision: -1 } })).status).toBe(400);
    });
  });

  it('starts again on a set-up schema without a setup code', async () => {
    const again: string[] = [];
    const second = await createApp({ pool, schema, log: (l) => again.push(l) });
    expect(again).toEqual([]);
    await second.close();
  });
});

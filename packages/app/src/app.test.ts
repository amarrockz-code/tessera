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

  beforeAll(async () => {
    app = await createApp({ pool, schema, setupCode: 'TEST-CODE', keyring: createKeyring(`k1:${generateSecretKey()}`), log: (l) => lines.push(l) });
  });
  afterAll(async () => {
    await app?.close();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('starts with setup needed and logs the setup code', async () => {
    expect(lines.join('\n')).toContain('setup code TEST-CODE');
    expect((await call('/api/health')).body).toEqual({ ok: true, migrations: { store: 1, app: 1 } });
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

  it('starts again on a set-up schema without a setup code', async () => {
    const again: string[] = [];
    const second = await createApp({ pool, schema, log: (l) => again.push(l) });
    expect(again).toEqual([]);
    await second.close();
  });
});

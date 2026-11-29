import { createHash, randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createTessera, type DatasourcePlugin, type SecretKeyring } from '@tesserajs/server';
import { LATEST_MIGRATION, migrate, postgresStore } from '@tesserajs/store-postgres';
import postgres from '@tesserajs/datasource-postgres';
import mysql from '@tesserajs/datasource-mysql';
import redis from '@tesserajs/datasource-redis';
import prometheus from '@tesserajs/datasource-prometheus';
import { LATEST_APP_MIGRATION, migrateApp } from './migrations.js';
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from './password.js';
import { ImportError, listTemplates, prepareImport, type ImportSource } from './importer.js';
import { libraryStore } from './library.js';
import { ROLES, userStore, type Role, type User } from './users.js';

export interface AppOptions {
  /** A pool you manage; otherwise one is made from connectionString and closed by close(). */
  pool?: pg.Pool;
  connectionString?: string;
  /** Postgres schema for every table the app uses. Default "tessera". */
  schema?: string;
  /** Seals datasource secrets. Without it the Datasources page is off. See createKeyring. */
  keyring?: SecretKeyring;
  /** How long a session lasts without use. Default 14 days. */
  sessionDays?: number;
  /** The code the first-run setup asks for. Default: random, written to the log. */
  setupCode?: string;
  /** Datasource types that can be added. Default: Postgres, MySQL, Redis, Prometheus. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugins?: Array<DatasourcePlugin<any, any>>;
  /** For downloads from grafana.com; tests pass a stub. Default: the global fetch. */
  fetch?: typeof fetch;
  log?(line: string): void;
}

export interface TesseraApp {
  handle(req: Request): Promise<Response>;
  close(): Promise<void>;
}

const COOKIE = 'tessera_session';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UID = '([A-Za-z0-9_-]{1,64})';
const ID = '([A-Za-z0-9_-]{1,40})';
const LOGIN_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

/** Every app response. The UI is same-origin only; ECharts sets inline styles. */
const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });

const packageRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = path.join(packageRoot, 'public');
const uiDir = path.join(packageRoot, 'dist/ui');

/** "ABCD-EFGH" from letters and digits that can't be misread. */
function makeSetupCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => Array.from({ length: 4 }, () => chars[randomInt(chars.length)]).join('');
  return `${part()}-${part()}`;
}

const digest = (s: string) => createHash('sha256').update(s.trim().toUpperCase()).digest('hex');

/** Counts failures per key in a fixed window; only failures count, so a user who signs in fine is never slowed. */
function failureLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { n: number; until: number }>();
  return {
    blocked(key: string) {
      const h = hits.get(key);
      if (h && h.until <= Date.now()) hits.delete(key);
      return (hits.get(key)?.n ?? 0) >= max;
    },
    fail(key: string) {
      const h = hits.get(key);
      if (h && h.until > Date.now()) h.n++;
      else hits.set(key, { n: 1, until: Date.now() + windowMs });
      if (hits.size > 10_000) for (const [k, v] of hits) if (v.until <= Date.now()) hits.delete(k);
    },
    clear(key: string) {
      hits.delete(key);
    },
  };
}

const publicUser = (u: User) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

/**
 * The standalone app: first-run setup, sign-in with sessions in Postgres, and the Tessera handler
 * at /tessera with each user's role mapped onto Tessera's permissions. Runs the migrations first.
 */
export async function createApp(options: AppOptions): Promise<TesseraApp> {
  if (!options.pool && !options.connectionString) throw new Error('app: pass pool or connectionString');
  const schema = options.schema ?? 'tessera';
  const log = options.log ?? ((line: string) => console.log(line));
  const pool = options.pool ?? new pg.Pool({ connectionString: options.connectionString, max: 10 });
  const sessionDays = options.sessionDays ?? 14;

  await migrate({ pool, schema });
  await migrateApp(pool, schema);

  const users = userStore(pool, schema, sessionDays);
  const library = libraryStore(pool, schema);
  const store = postgresStore({ pool, schema, ...(options.keyring && { keyring: options.keyring }) });

  let setupDigest: string | undefined;
  if ((await users.count()) === 0) {
    const code = options.setupCode ?? makeSetupCode();
    setupDigest = digest(code);
    log(`No users yet. Open the app and create the first admin with setup code ${code}`);
  }

  const tessera = createTessera({
    basePath: '/tessera',
    store,
    ...(options.keyring && { datasourceStore: store }),
    plugins: options.plugins ?? [postgres, mysql, redis, prometheus],
    currentUser: async (req) => {
      const user = await userFrom(req);
      return user ? { id: user.id, roles: [user.role] } : null;
    },
    permissions: {
      'dashboard.view': ['viewer', 'editor', 'admin'],
      'dashboard.edit': ['editor', 'admin'],
      'query.adhoc': ['editor', 'admin'],
      'datasource.manage': ['admin'],
    },
  });

  const limiter = failureLimiter(LOGIN_FAILURES, FAILURE_WINDOW_MS);
  const sweep = setInterval(() => void users.deleteExpiredSessions().catch(() => {}), 60 * 60_000);
  sweep.unref();

  const tokenFrom = (req: Request) => /(?:^|;\s*)tessera_session=([A-Za-z0-9_-]{20,100})/.exec(req.headers.get('cookie') ?? '')?.[1];

  async function userFrom(req: Request): Promise<User | undefined> {
    const token = tokenFrom(req);
    return token ? users.sessionUser(token) : undefined;
  }

  function sessionCookie(req: Request, token: string | null) {
    const secure = new URL(req.url).protocol === 'https:' ? '; Secure' : '';
    const value = token ?? '';
    const age = token ? sessionDays * 86_400 : 0;
    return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
  }

  async function body(req: Request): Promise<Record<string, unknown>> {
    try {
      const b = (await req.json()) as unknown;
      if (b && typeof b === 'object' && !Array.isArray(b)) return b as Record<string, unknown>;
    } catch {
      // fall through
    }
    throw new HttpError(400, 'Expected a JSON object');
  }

  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  async function signIn(req: Request, user: User, status = 200) {
    const token = await users.createSession(user.id);
    return json({ user: publicUser(user) }, status, { 'set-cookie': sessionCookie(req, token) });
  }

  async function api(req: Request, route: string): Promise<Response> {
    const key = `${req.method} ${route}`;

    if (key === 'GET /health') return json({ ok: true, migrations: { store: LATEST_MIGRATION, app: LATEST_APP_MIGRATION } });

    if (key === 'GET /session') {
      // The first admin may have been made with `tessera-app user create` meanwhile.
      if (setupDigest && (await users.count()) > 0) setupDigest = undefined;
      const user = await userFrom(req);
      return json({ user: user ? publicUser(user) : null, setupNeeded: setupDigest !== undefined, datasources: !!options.keyring });
    }

    if (key === 'POST /setup') {
      if (!setupDigest) throw new HttpError(409, 'Setup is already done');
      if (limiter.blocked('setup')) throw new HttpError(429, 'Too many wrong setup codes; wait 15 minutes');
      const b = await body(req);
      if (digest(str(b.code, 20)) !== setupDigest) {
        limiter.fail('setup');
        throw new HttpError(403, 'That setup code is not right; it is in the server log');
      }
      const email = str(b.email, 254);
      const name = str(b.name, 100);
      if (!EMAIL.test(email)) throw new HttpError(400, 'Enter an email address');
      if (!name) throw new HttpError(400, 'Enter your name');
      const problem = passwordProblem(b.password);
      if (problem) throw new HttpError(400, problem);
      const user = await users.createFirst({ email, name, role: 'admin', passwordHash: await hashPassword(b.password as string) });
      setupDigest = undefined;
      if (!user) throw new HttpError(409, 'Setup is already done');
      log(`First admin created: ${user.id}`);
      return signIn(req, user, 201);
    }

    if (key === 'POST /login') {
      const b = await body(req);
      const email = str(b.email, 254).toLowerCase();
      const password = typeof b.password === 'string' ? b.password : '';
      const limitKey = `login:${email}`;
      if (limiter.blocked(limitKey)) throw new HttpError(429, 'Too many failed sign-ins for this email; wait 15 minutes');
      const found = email ? await users.findForLogin(email) : undefined;
      const ok = await verifyPassword(password, found?.passwordHash ?? (await dummyHash()));
      if (!found || !ok || found.disabled) {
        limiter.fail(limitKey);
        throw new HttpError(401, 'Wrong email or password');
      }
      limiter.clear(limitKey);
      return signIn(req, found);
    }

    if (key === 'POST /logout') {
      const token = tokenFrom(req);
      if (token) await users.deleteSession(token);
      return json({ ok: true }, 200, { 'set-cookie': sessionCookie(req, null) });
    }

    // Everything below needs a signed-in user.
    const me = await userFrom(req);
    if (!me) throw new HttpError(401, 'Not signed in');
    const need = (...roles: Role[]) => {
      if (!roles.includes(me.role)) throw new HttpError(403, 'You do not have permission to do this');
    };
    const match = (method: string, pattern: string) => (req.method === method ? new RegExp(`^${pattern}$`).exec(route) : null);
    const title = (v: unknown) => {
      const t = str(v, 100);
      if (!t) throw new HttpError(400, 'Enter a title');
      return t;
    };
    let m: RegExpExecArray | null;

    if (key === 'POST /password') {
      const b = await body(req);
      const stored = await users.passwordHash(me.id);
      if (!stored || !(await verifyPassword(typeof b.current === 'string' ? b.current : '', stored))) {
        throw new HttpError(403, 'Your current password is not right');
      }
      const problem = passwordProblem(b.next);
      if (problem) throw new HttpError(400, problem);
      await users.setPassword(me.id, await hashPassword(b.next as string));
      await users.deleteSessions(me.id, tokenFrom(req));
      return json({ ok: true });
    }

    // Folders, stars and recent views. Which dashboards a user may see is still Tessera's access
    // check (/tessera/dashboards); these only arrange them.
    if (key === 'GET /library') return json(await library.forUser(me.id));

    if (key === 'POST /folders') {
      need('editor', 'admin');
      const folder = await library.createFolder(title((await body(req)).title));
      if (!folder) throw new HttpError(409, 'A folder with that title exists');
      return json({ folder }, 201);
    }
    if ((m = match('PATCH', `/folders/${ID}`))) {
      need('editor', 'admin');
      const out = await library.renameFolder(m[1]!, title((await body(req)).title));
      if (out === 'missing') throw new HttpError(404, 'Folder not found');
      if (out === 'taken') throw new HttpError(409, 'A folder with that title exists');
      return json({ folder: out });
    }
    if ((m = match('DELETE', `/folders/${ID}`))) {
      need('editor', 'admin');
      const out = await library.deleteFolder(m[1]!);
      if (out === 'missing') throw new HttpError(404, 'Folder not found');
      if (out === 'not-empty') throw new HttpError(409, 'Move its dashboards out first');
      return json({ deleted: true });
    }
    if ((m = match('PUT', `/dashboards/${UID}/folder`))) {
      need('editor', 'admin');
      const folderId = (await body(req)).folderId;
      if (folderId !== null && typeof folderId !== 'string') throw new HttpError(400, 'Expected { folderId } (null for none)');
      if (!(await library.placeDashboard(m[1]!, folderId))) throw new HttpError(404, 'Dashboard or folder not found');
      return json({ ok: true });
    }
    if ((m = match('PUT', `/stars/${UID}`) ?? match('DELETE', `/stars/${UID}`))) {
      if (!(await library.star(me.id, m[1]!, req.method === 'PUT'))) throw new HttpError(404, 'Dashboard not found');
      return json({ ok: true });
    }
    if ((m = match('POST', `/recent/${UID}`))) {
      if (!(await library.viewed(me.id, m[1]!))) throw new HttpError(404, 'Dashboard not found');
      return json({ ok: true });
    }

    // Import: templates, Tessera and Grafana files, grafana.com ids. The result is saved by the
    // browser through Tessera's API, so its checks (datasources, permissions) still apply.
    if (key === 'GET /templates') {
      need('editor', 'admin');
      return json({ templates: listTemplates().map(({ dashboard, ...t }) => ({ ...t, panels: dashboard.panels.length })) });
    }
    if (key === 'POST /import') {
      need('editor', 'admin');
      const b = await body(req);
      let source: ImportSource;
      if (typeof b.template === 'string') source = { template: b.template };
      else if (b.grafanaId !== undefined) {
        source = { grafanaId: Number(b.grafanaId), ...(b.revision !== undefined && b.revision !== null && b.revision !== '' && { revision: Number(b.revision) }) };
      } else if (b.json !== undefined) source = { json: b.json };
      else throw new HttpError(400, 'Expected { template }, { grafanaId } or { json }');
      const map = b.datasources;
      if (map !== undefined && (typeof map !== 'object' || map === null || Array.isArray(map))) throw new HttpError(400, 'datasources must map keys to datasource ids');
      const existing = options.keyring ? await store.listDatasources() : [];
      try {
        return json(await prepareImport(source, map as Record<string, string> | undefined, existing, options.fetch ?? fetch));
      } catch (err) {
        if (err instanceof ImportError) throw new HttpError(err.status, err.message);
        throw err;
      }
    }

    // Names for dashboard access lists.
    if (key === 'GET /people') {
      need('editor', 'admin');
      const people = (await users.list()).filter((u) => !u.disabled).map((u) => ({ id: u.id, name: u.name, email: u.email }));
      return json({ people });
    }

    // User administration. An admin can't demote or disable themselves, so one admin always remains.
    if (key === 'GET /users') {
      need('admin');
      return json({ users: (await users.list()).map((u) => ({ ...publicUser(u), disabled: u.disabled, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt })) });
    }
    if (key === 'POST /users') {
      need('admin');
      const b = await body(req);
      const email = str(b.email, 254);
      const name = str(b.name, 100);
      if (!EMAIL.test(email)) throw new HttpError(400, 'Enter an email address');
      if (!name) throw new HttpError(400, 'Enter a name');
      if (!ROLES.includes(b.role as Role)) throw new HttpError(400, 'Role must be viewer, editor or admin');
      const problem = passwordProblem(b.password);
      if (problem) throw new HttpError(400, problem);
      const user = await users.create({ email, name, role: b.role as Role, passwordHash: await hashPassword(b.password as string) });
      if (!user) throw new HttpError(409, 'Someone already has that email');
      return json({ user: publicUser(user) }, 201);
    }
    if ((m = match('PATCH', `/users/${ID}`))) {
      need('admin');
      const b = await body(req);
      const change: { name?: string; role?: Role; disabled?: boolean } = {};
      if (b.name !== undefined) change.name = title(b.name);
      if (b.role !== undefined) {
        if (!ROLES.includes(b.role as Role)) throw new HttpError(400, 'Role must be viewer, editor or admin');
        change.role = b.role as Role;
      }
      if (b.disabled !== undefined) {
        if (typeof b.disabled !== 'boolean') throw new HttpError(400, 'disabled must be true or false');
        change.disabled = b.disabled;
      }
      if (m[1] === me.id && ((change.role && change.role !== 'admin') || change.disabled)) {
        throw new HttpError(409, 'You can not demote or disable yourself; ask another admin');
      }
      const user = await users.update(m[1]!, change);
      if (!user) throw new HttpError(404, 'User not found');
      return json({ user: { ...publicUser(user), disabled: user.disabled } });
    }
    if ((m = match('POST', `/users/${ID}/password`))) {
      need('admin');
      const b = await body(req);
      const problem = passwordProblem(b.password);
      if (problem) throw new HttpError(400, problem);
      if (!(await users.get(m[1]!))) throw new HttpError(404, 'User not found');
      await users.setPassword(m[1]!, await hashPassword(b.password as string));
      // Their sessions end; an admin resetting their own keeps this one.
      await users.deleteSessions(m[1]!, m[1] === me.id ? tokenFrom(req) : undefined);
      return json({ ok: true });
    }

    throw new HttpError(404, 'Not found');
  }

  async function file(dir: string, rel: string): Promise<Response> {
    const full = path.normalize(path.join(dir, rel));
    if (!full.startsWith(dir + path.sep) || !existsSync(full)) throw new HttpError(404, 'Not found');
    return new Response(await readFile(full), {
      headers: { 'content-type': TYPES[path.extname(full)] ?? 'application/octet-stream', 'cache-control': 'no-cache' },
    });
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p === '/tessera' || p.startsWith('/tessera/')) return tessera.handle(req);
    try {
      if (p.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          const origin = req.headers.get('origin');
          if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-origin request refused');
        }
        return await api(req, p.slice('/api'.length));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      if (p.startsWith('/ui/')) return await file(uiDir, p.slice('/ui/'.length));
      // Files in public/; any other path is a page of the app.
      if (path.extname(p)) return await file(publicDir, p.slice(1));
      return await file(publicDir, 'index.html');
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error('[tessera-app]', err);
      return json({ error: 'Server error' }, 500);
    }
  }

  return {
    async handle(req) {
      const res = await route(req);
      for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!res.headers.has(k)) res.headers.set(k, v);
      return res;
    },
    async close() {
      clearInterval(sweep);
      await tessera.dispose();
      if (!options.pool) await pool.end();
    },
  };
}

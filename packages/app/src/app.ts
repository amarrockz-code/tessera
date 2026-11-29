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
import { userStore, type User } from './users.js';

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
  log?(line: string): void;
}

export interface TesseraApp {
  handle(req: Request): Promise<Response>;
  close(): Promise<void>;
}

const COOKIE = 'tessera_session';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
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

    if (key === 'POST /password') {
      const user = await userFrom(req);
      if (!user) throw new HttpError(401, 'Not signed in');
      const b = await body(req);
      const stored = await users.passwordHash(user.id);
      if (!stored || !(await verifyPassword(typeof b.current === 'string' ? b.current : '', stored))) {
        throw new HttpError(403, 'Your current password is not right');
      }
      const problem = passwordProblem(b.next);
      if (problem) throw new HttpError(400, problem);
      await users.setPassword(user.id, await hashPassword(b.next as string));
      await users.deleteSessions(user.id, tokenFrom(req));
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

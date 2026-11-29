// Local demo host. Run from the repo root: pnpm demo
// Mounts the Tessera handler at /tessera, serves the page and the bundled element.
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKeyring, createTessera, memoryStore, nodeHandler } from '@tesserajs/server';
import { migrate, postgresStore } from '@tesserajs/store-postgres';
import postgres from '@tesserajs/datasource-postgres';
import redis from '@tesserajs/datasource-redis';
import mysql from '@tesserajs/datasource-mysql';
import prometheus from '@tesserajs/datasource-prometheus';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
if (!process.env.DEMO_PG_URL) throw new Error('Set DEMO_PG_URL in tessera/.env (the demo Postgres database; seed it with node apps/demo/seed.mjs)');

const PORT = Number(process.env.PORT ?? 3100); // tessera port block 3100-3109
const pg = new URL(process.env.DEMO_PG_URL);

function mysqlConfig(u) {
  return {
    host: u.hostname,
    port: Number(u.port || 3306),
    database: u.pathname.slice(1),
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    rowLimit: 5_000,
    statementTimeoutMs: 5_000,
  };
}

const dashboards = await Promise.all(
  (await readdir(path.join(here, 'dashboards')))
    .filter((f) => f.endsWith('.json'))
    .map(async (f) => JSON.parse(await readFile(path.join(here, 'dashboards', f), 'utf8'))),
);

// With DEMO_STORE_URL, dashboards and added datasources live in Postgres (tessera_dev) and survive
// restarts; the JSON files seed dashboards that are not there yet. Without it, an in-memory store.
let store = memoryStore(dashboards, { writable: true });
let pgStore;
if (process.env.DEMO_STORE_URL) {
  await migrate({ connectionString: process.env.DEMO_STORE_URL });
  pgStore = postgresStore({
    connectionString: process.env.DEMO_STORE_URL,
    ...(process.env.DEMO_SECRET_KEYS && { keyring: createKeyring(process.env.DEMO_SECRET_KEYS) }),
  });
  for (const d of dashboards) if (!(await pgStore.get(d.uid))) await pgStore.save(d, { expectedVersion: 0, userId: 'seed', message: 'Seeded from apps/demo/dashboards' });
  store = pgStore;
}

// Demo login: the page's "View as" switch sets this cookie. A real host uses its own session.
// "editor" builds dashboards (dashboard.edit + query.adhoc) but cannot manage datasources.
const ROLES = { superadmin: ['superadmin'], editor: ['editor'], viewer: ['viewer'], guest: ['guest'] };
const roleFrom = (req) => /(?:^|;\s*)demo_role=(\w+)/.exec(req.headers.get('cookie') ?? '')?.[1] ?? 'superadmin';

const tessera = createTessera({
  basePath: '/tessera',
  store,
  ...(pgStore?.listDatasources && process.env.DEMO_SECRET_KEYS && { datasourceStore: pgStore }),
  // Types the datasource admin can add.
  plugins: [postgres, mysql, redis, prometheus],
  datasources: {
    // Sample website visits and signups (schema web, from seed.mjs), read-only transactions.
    web: {
      plugin: postgres,
      config: {
        host: pg.hostname,
        port: Number(pg.port || 5432),
        database: pg.pathname.slice(1),
        user: decodeURIComponent(pg.username),
        password: decodeURIComponent(pg.password),
        rowLimit: 5_000,
        statementTimeoutMs: 5_000,
      },
    },
    // Sample BullMQ-style job queues (from seed.mjs). Reads only keys under bull: through the read-command allowlist.
    ...(process.env.DEMO_REDIS_URL && {
      queues: { plugin: redis, config: { url: process.env.DEMO_REDIS_URL, keyPrefix: 'bull:' } },
    }),
    // Seeded orders in the local MySQL (tessera_demo), through a SELECT-only user.
    ...(process.env.DEMO_MYSQL_URL && { shop: { plugin: mysql, config: mysqlConfig(new URL(process.env.DEMO_MYSQL_URL)) } }),
    // The local Prometheus, scraping itself.
    ...(process.env.DEMO_PROM_URL && { prom: { plugin: prometheus, config: { url: process.env.DEMO_PROM_URL, minStepMs: 5_000 } } }),
  },
  currentUser: (req) => {
    const role = roleFrom(req);
    return { id: `demo-${role}`, roles: ROLES[role] ?? ['guest'] };
  },
  onQuery: (e) => console.log(`[audit] ${e.userId} ${e.dashboardUid}#${e.panelId}${e.refId} ${e.durationMs}ms ${e.cached ? 'cached' : `${e.rows} rows`}${e.error ? ` error: ${e.error}` : ''}`),
  permissions: {
    'dashboard.view': ['*'],
    'dashboard.edit': ['superadmin', 'editor'],
    'query.adhoc': ['superadmin', 'editor'],
    'datasource.manage': ['superadmin'],
  },
});

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const publicDir = path.join(here, 'public');
// The element's standalone browser build, served at /assets/.
const assetsDir = path.dirname(fileURLToPath(import.meta.resolve('@tesserajs/element/browser/tessera.js')));

const tesseraNode = nodeHandler(tessera);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/tessera/')) {
      await tesseraNode(req, res);
      return;
    }
    const [root, rel] = url.pathname.startsWith('/assets/')
      ? [assetsDir, url.pathname.slice('/assets/'.length)]
      : [publicDir, url.pathname === '/' ? 'index.html' : url.pathname.slice(1)];
    const file = path.normalize(path.join(root, rel));
    if (!file.startsWith(root + path.sep) || !existsSync(file)) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(await readFile(file));
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500);
    res.end('Server error');
  }
});

server.listen(PORT, () => console.log(`Tessera demo on http://localhost:${PORT}`));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await tessera.dispose(); await pgStore?.close(); process.exit(0); });

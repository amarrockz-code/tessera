import http from 'node:http';
import { createKeyring, nodeHandler } from '@tesserajs/server';
import { createApp, type AppOptions } from './app.js';

export interface ServeOptions extends AppOptions {
  /** Default 3101. */
  port?: number;
  /** Default 127.0.0.1: put a reverse proxy in front for other machines. */
  host?: string;
  /** The URL browsers use, e.g. https://dash.example.com. Needed behind a TLS proxy. */
  publicOrigin?: string;
}

/**
 * Settings from the environment:
 * TESSERA_STORE_URL (required), TESSERA_SCHEMA, TESSERA_SECRET_KEYS, TESSERA_PUBLIC_ORIGIN,
 * TESSERA_SETUP_CODE, TESSERA_SESSION_DAYS, PORT, HOST.
 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServeOptions {
  if (!env.TESSERA_STORE_URL) throw new Error('Set TESSERA_STORE_URL to a Postgres URL (a role that can create the schema "tessera")');
  const num = (name: string) => {
    const v = env[name];
    if (v === undefined || v === '') return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${name} must be a positive whole number`);
    return n;
  };
  const port = num('PORT');
  const sessionDays = num('TESSERA_SESSION_DAYS');
  return {
    connectionString: env.TESSERA_STORE_URL,
    ...(env.TESSERA_SCHEMA && { schema: env.TESSERA_SCHEMA }),
    ...(env.TESSERA_SECRET_KEYS && { keyring: createKeyring(env.TESSERA_SECRET_KEYS) }),
    ...(env.TESSERA_PUBLIC_ORIGIN && { publicOrigin: new URL(env.TESSERA_PUBLIC_ORIGIN).origin }),
    ...(env.TESSERA_SETUP_CODE && { setupCode: env.TESSERA_SETUP_CODE }),
    ...(sessionDays && { sessionDays }),
    ...(port && { port }),
    ...(env.HOST && { host: env.HOST }),
  };
}

/** Starts the app on node:http. Resolves once it is listening; stops cleanly on SIGINT/SIGTERM. */
export async function serve(options: ServeOptions): Promise<http.Server> {
  const app = await createApp(options);
  // Imported Grafana dashboards can be large (Node Exporter Full is ~0.5 MB).
  const handler = nodeHandler(app, { maxBodyBytes: 10_000_000, ...(options.publicOrigin && { publicOrigin: options.publicOrigin }) });
  const server = http.createServer((req, res) => {
    handler(req, res).catch((err: unknown) => {
      console.error('[tessera-app]', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  const port = options.port ?? 3101;
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve) => server.listen(port, host, resolve));
  (options.log ?? console.log)(`Tessera on ${options.publicOrigin ?? `http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`}`);
  const stop = () => {
    server.close();
    void app.close().finally(() => process.exit(0));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return server;
}

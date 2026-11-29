#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { configFromEnv, serve } from './serve.js';

const USAGE = `Usage: tessera-app [serve] [--env-file <path>]

Starts the Tessera dashboard app (default http://127.0.0.1:3101).

Environment:
  TESSERA_STORE_URL      Postgres URL; the role creates and writes schema "tessera" (required)
  TESSERA_SECRET_KEYS    Keys that seal datasource passwords ("id:key"; tessera gen-key makes one).
                         Without it, datasources can't be added.
  TESSERA_PUBLIC_ORIGIN  The URL people open, e.g. https://dash.example.com (behind a TLS proxy)
  TESSERA_SETUP_CODE     The first-run setup code (default: random, printed below)
  TESSERA_SCHEMA         Default "tessera"
  TESSERA_SESSION_DAYS   Default 14
  PORT, HOST             Default 3101, 127.0.0.1`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { 'env-file': { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command = 'serve'] = positionals;
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  if (command !== 'serve') {
    console.error(`Unknown command "${command}"\n\n${USAGE}`);
    return 1;
  }
  if (values['env-file']) process.loadEnvFile(values['env-file']);
  await serve(configFromEnv());
  return -1; // keep running
}

main().then(
  (code) => {
    if (code >= 0) process.exit(code);
  },
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);

#!/usr/bin/env node
import { parseArgs } from 'node:util';
import pg from 'pg';
import { createKeyring, generateSecretKey } from '@tesserajs/server';
import { postgresStore } from '@tesserajs/store-postgres';
import { USER_USAGE, migrateAll, userCommand } from './commands.js';
import { configFromEnv, serve } from './serve.js';

const USAGE = `Usage: tessera-app <command> [--env-file <path>]

Commands:
  serve              Start the app (the default; http://127.0.0.1:3101)
  migrate            Create or upgrade the tables (serve also does this on start)
  gen-key            Print a new key for TESSERA_SECRET_KEYS
  rotate-keys        Re-seal datasource passwords with the first key in TESSERA_SECRET_KEYS
  user ...           Manage users from the terminal:
${USER_USAGE.split('\n').map((l) => `                     ${l}`.trimEnd()).join('\n')}

Environment (or the file given with --env-file):
  TESSERA_STORE_URL      Postgres URL; the role creates and writes schema "tessera" (required)
  TESSERA_SECRET_KEYS    Keys that seal datasource passwords ("id:key", from gen-key).
                         Without it, datasources can't be added.
  TESSERA_PUBLIC_ORIGIN  The URL people open, e.g. https://dash.example.com (behind a TLS proxy)
  TESSERA_SETUP_CODE     The first-run setup code (default: random, printed in the log)
  TESSERA_SCHEMA         Default "tessera"
  TESSERA_SESSION_DAYS   Default 14
  PORT, HOST             Default 3101, 127.0.0.1`;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      'env-file': { type: 'string' },
      email: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      'password-stdin': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command = 'serve', sub] = positionals;
  if (values.help || command === 'help') {
    console.log(USAGE);
    return 0;
  }
  if (command === 'gen-key') {
    console.log(generateSecretKey());
    return 0;
  }
  if (!['serve', 'migrate', 'user', 'rotate-keys'].includes(command)) {
    console.error(`Unknown command "${command}"\n\n${USAGE}`);
    return 1;
  }
  if (values['env-file']) process.loadEnvFile(values['env-file']);
  const config = configFromEnv();
  if (command === 'serve') {
    await serve(config);
    return -1; // keep running
  }

  const pool = new pg.Pool({ connectionString: config.connectionString, max: 2 });
  const schema = config.schema ?? 'tessera';
  try {
    const migrated = await migrateAll(pool, schema);
    if (command === 'migrate') {
      console.log(migrated);
      return 0;
    }
    if (command === 'rotate-keys') {
      if (!process.env.TESSERA_SECRET_KEYS) {
        console.error('Set TESSERA_SECRET_KEYS ("new:key,old:key", the new key first)');
        return 1;
      }
      const keyring = createKeyring(process.env.TESSERA_SECRET_KEYS);
      const n = await postgresStore({ pool, schema, keyring }).reencryptSecrets();
      console.log(`Re-sealed ${n} secret${n === 1 ? '' : 's'} with key "${keyring.currentKeyId}"`);
      return 0;
    }
    return await userCommand(
      pool,
      schema,
      { sub, email: values.email, name: values.name, role: values.role, passwordStdin: values['password-stdin'] },
      { readStdin, out: (l) => console.log(l), err: (l) => console.error(l) },
    );
  } finally {
    await pool.end();
  }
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

#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createKeyring, generateSecretKey } from '@tesserajs/server';
import { LATEST_MIGRATION, migrate, postgresStore } from './index.js';

const USAGE = `Usage: tessera <command> [--url <postgres url>] [--schema <name>]

Commands:
  migrate       Create or upgrade the store's tables (schema "tessera" by default)
  rotate-keys   Re-seal datasource secrets with the first key in TESSERA_SECRET_KEYS
  gen-key       Print a new random secret key

--url defaults to TESSERA_STORE_URL.`;

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { url: { type: 'string' }, schema: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 1;
  }
  if (command === 'gen-key') {
    console.log(generateSecretKey());
    return 0;
  }

  const connectionString = values.url ?? process.env.TESSERA_STORE_URL;
  if (!connectionString) {
    console.error('Set TESSERA_STORE_URL or pass --url');
    return 1;
  }
  const schema = values.schema ?? 'tessera';

  if (command === 'migrate') {
    const applied = await migrate({ connectionString, schema });
    console.log(applied.length
      ? `Applied migrations ${applied.join(', ')} to schema "${schema}"`
      : `Schema "${schema}" is up to date (migration ${LATEST_MIGRATION})`);
    return 0;
  }
  if (command === 'rotate-keys') {
    const keys = process.env.TESSERA_SECRET_KEYS;
    if (!keys) {
      console.error('Set TESSERA_SECRET_KEYS ("newid:key,oldid:key", the new key first)');
      return 1;
    }
    const keyring = createKeyring(keys);
    const store = postgresStore({ connectionString, schema, keyring });
    try {
      const n = await store.reencryptSecrets();
      console.log(`Re-sealed ${n} secret${n === 1 ? '' : 's'} with key "${keyring.currentKeyId}"`);
    } finally {
      await store.close();
    }
    return 0;
  }
  console.error(`Unknown command "${command}"\n\n${USAGE}`);
  return 1;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);

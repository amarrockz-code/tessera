import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type TesseraApp } from './app.js';
import { migrateAll, userCommand, type CommandIo } from './commands.js';
import { verifyPassword } from './password.js';
import { userStore } from './users.js';

/** `tessera-app migrate` and `tessera-app user ...` against a real Postgres (TESSERA_TEST_PG_URL), in a throwaway schema. */
const url = process.env.TESSERA_TEST_PG_URL;
const schema = `tessera_app_cli_${Math.random().toString(36).slice(2, 8)}`;

describe.skipIf(!url)('app commands (live)', () => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const users = userStore(pool, schema, 14);

  function io(stdin = '') {
    const lines = { out: [] as string[], err: [] as string[] };
    const io: CommandIo = { readStdin: async () => stdin, out: (l) => lines.out.push(l), err: (l) => lines.err.push(l) };
    return { io, lines };
  }
  const run = (args: Parameters<typeof userCommand>[2], stdin?: string) => {
    const t = io(stdin);
    return userCommand(pool, schema, args, t.io).then((code) => ({ code, ...t.lines }));
  };

  let app: TesseraApp;
  const setupNeeded = async () =>
    ((await (await app.handle(new Request('http://app.test/api/session'))).json()) as { setupNeeded: boolean }).setupNeeded;

  beforeAll(async () => {
    expect(await migrateAll(pool, schema)).toMatch(/^Applied store migrations \[1\] and app migrations \[1, 2\]/);
    // A server already running with no users, waiting for setup.
    app = await createApp({ pool, schema, log: () => {} });
  });
  afterAll(async () => {
    await app?.close();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('migrate is idempotent', async () => {
    expect(await migrateAll(pool, schema)).toBe(`Schema "${schema}" is up to date`);
  });

  it('creates a user with a printed random password, or one from stdin', async () => {
    expect((await run({ sub: 'list' })).out).toEqual(['No users yet.']);
    expect(await setupNeeded()).toBe(true);
    const made = await run({ sub: 'create', email: 'root@example.com', name: 'Root', role: 'admin' });
    expect(made.code).toBe(0);
    const pw = /^Password: (\S{16})$/.exec(made.out[1]!)?.[1];
    expect(pw).toBeDefined();
    const stored = await users.findForLogin('root@example.com');
    expect(stored?.role).toBe('admin');
    expect(await verifyPassword(pw!, stored!.passwordHash)).toBe(true);
    // The running server stops offering setup without a restart.
    expect(await setupNeeded()).toBe(false);

    const piped = await run({ sub: 'create', email: 'v@example.com', name: 'V', passwordStdin: true }, 'from stdin pass\n');
    expect(piped.out).toEqual(['Created viewer v@example.com']); // no password echoed
    expect(await verifyPassword('from stdin pass', (await users.findForLogin('v@example.com'))!.passwordHash)).toBe(true);

    expect((await run({ sub: 'create', email: 'ROOT@example.com', name: 'Again' })).err[0]).toMatch(/already has/);
    expect((await run({ sub: 'create', email: 'x@example.com', name: 'X', passwordStdin: true }, 'short')).err[0]).toMatch(/at least 10/);
    expect((await run({ sub: 'create', email: 'x@example.com', name: 'X', role: 'owner' })).code).toBe(1);
    expect((await run({ sub: 'list' })).out).toEqual(['root@example.com\tadmin\tactive\tRoot', 'v@example.com\tviewer\tactive\tV']);
  });

  it('reset-password and set-role recover a locked-out account', async () => {
    const v = (await users.findForLogin('v@example.com'))!;
    const token = await users.createSession(v.id);
    await users.update(v.id, { disabled: true });

    const reset = await run({ sub: 'reset-password', email: 'v@example.com', passwordStdin: true }, 'a fresh password');
    expect(reset.out).toEqual(['New password set for v@example.com; their sessions are signed out']);
    expect(await users.sessionUser(token)).toBeUndefined();
    const after = (await users.findForLogin('v@example.com'))!;
    expect(after.disabled).toBe(false);
    expect(await verifyPassword('a fresh password', after.passwordHash)).toBe(true);

    expect((await run({ sub: 'set-role', email: 'v@example.com', role: 'admin' })).out).toEqual(['v@example.com is now admin and can sign in']);
    expect((await users.findForLogin('v@example.com'))!.role).toBe('admin');
    expect((await run({ sub: 'set-role', email: 'nobody@example.com', role: 'admin' })).err).toEqual(['No user with email nobody@example.com']);
    expect((await run({ sub: 'nope' })).code).toBe(1);
  });
});

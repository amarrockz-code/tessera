import { randomInt } from 'node:crypto';
import type pg from 'pg';
import { migrate } from '@tesserajs/store-postgres';
import { migrateApp } from './migrations.js';
import { hashPassword, passwordProblem } from './password.js';
import { ROLES, userStore, type Role } from './users.js';

export const USER_USAGE = `tessera-app user list
tessera-app user create --email <email> --name <name> [--role viewer|editor|admin] [--password-stdin]
tessera-app user reset-password --email <email> [--password-stdin]
tessera-app user set-role --email <email> --role viewer|editor|admin

Passwords are never taken as arguments (they would stay in the shell history). Without
--password-stdin a random one is made and printed once. reset-password and set-role also turn
the account back on; reset-password signs the user out everywhere.`;

export interface CommandIo {
  /** The whole of standard input, for --password-stdin. */
  readStdin(): Promise<string>;
  out(line: string): void;
  err(line: string): void;
}

/** Sixteen letters and digits that can't be misread. */
export function generatePassword(): string {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 16 }, () => chars[randomInt(chars.length)]).join('');
}

/** Store and app migrations, as the server runs them on start. Returns a line to print. */
export async function migrateAll(pool: pg.Pool, schema: string): Promise<string> {
  const store = await migrate({ pool, schema });
  const app = await migrateApp(pool, schema);
  return store.length || app.length
    ? `Applied store migrations [${store.join(', ')}] and app migrations [${app.join(', ')}] to schema "${schema}"`
    : `Schema "${schema}" is up to date`;
}

/**
 * `tessera-app user ...`: works on the database directly, for the first admin on a server with no
 * browser at hand, or when every admin is locked out. Returns the exit code.
 */
export async function userCommand(
  pool: pg.Pool,
  schema: string,
  args: { sub?: string; email?: string; name?: string; role?: string; passwordStdin?: boolean },
  io: CommandIo,
): Promise<number> {
  const users = userStore(pool, schema, 14);
  const role = args.role as Role | undefined;
  if (role !== undefined && !ROLES.includes(role)) {
    io.err('--role must be viewer, editor or admin');
    return 1;
  }
  const password = async (): Promise<string | undefined> => {
    const pw = args.passwordStdin ? (await io.readStdin()).replace(/\r?\n$/, '') : generatePassword();
    const problem = passwordProblem(pw);
    if (problem) {
      io.err(`Password: ${problem}`);
      return undefined;
    }
    return pw;
  };
  const found = async () => {
    if (!args.email) {
      io.err('--email is required');
      return undefined;
    }
    const u = await users.findForLogin(args.email);
    if (!u) io.err(`No user with email ${args.email}`);
    return u;
  };

  switch (args.sub) {
    case 'list': {
      const all = await users.list();
      if (!all.length) io.out('No users yet.');
      for (const u of all) io.out(`${u.email}\t${u.role}\t${u.disabled ? 'disabled' : 'active'}\t${u.name}`);
      return 0;
    }
    case 'create': {
      if (!args.email || !args.name) {
        io.err('--email and --name are required');
        return 1;
      }
      const pw = await password();
      if (!pw) return 1;
      const u = await users.create({ email: args.email, name: args.name, role: role ?? 'viewer', passwordHash: await hashPassword(pw) });
      if (!u) {
        io.err(`Someone already has the email ${args.email}`);
        return 1;
      }
      io.out(`Created ${u.role} ${u.email}`);
      if (!args.passwordStdin) io.out(`Password: ${pw}`);
      return 0;
    }
    case 'reset-password': {
      const u = await found();
      if (!u) return 1;
      const pw = await password();
      if (!pw) return 1;
      await users.setPassword(u.id, await hashPassword(pw));
      await users.deleteSessions(u.id);
      await users.update(u.id, { disabled: false });
      io.out(`New password set for ${u.email}; their sessions are signed out`);
      if (!args.passwordStdin) io.out(`Password: ${pw}`);
      return 0;
    }
    case 'set-role': {
      if (!role) {
        io.err('--role is required');
        return 1;
      }
      const u = await found();
      if (!u) return 1;
      await users.update(u.id, { role, disabled: false });
      io.out(`${u.email} is now ${role} and can sign in`);
      return 0;
    }
    default:
      io.err(USER_USAGE);
      return 1;
  }
}

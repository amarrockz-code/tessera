import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { quoteSchema } from './migrations.js';

export type Role = 'viewer' | 'editor' | 'admin';
export const ROLES: readonly Role[] = ['viewer', 'editor', 'admin'];

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  disabled: boolean;
  created_at: Date;
  last_login_at: Date | null;
  password_hash: string;
}

const toUser = (r: UserRow): User => ({
  id: r.id,
  email: r.email,
  name: r.name,
  role: r.role,
  disabled: r.disabled,
  createdAt: r.created_at.toISOString(),
  lastLoginAt: r.last_login_at?.toISOString() ?? null,
});

/** The cookie holds the token; the table holds only its hash, so a database leak gives no sessions. */
const sessionId = (token: string) => createHash('sha256').update(token).digest('hex');

export interface NewUser {
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
}

export function userStore(pool: pg.Pool, schema: string, sessionDays: number) {
  const s = quoteSchema(schema);
  const cols = 'id, email, name, role, disabled, created_at, last_login_at, password_hash';

  return {
    async count(): Promise<number> {
      const { rows } = await pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${s}.users`);
      return rows[0]!.n;
    },

    /** The first admin. Inserts only while there are no users; two setups at once can't both win. */
    async createFirst(input: NewUser): Promise<User | undefined> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tessera.app.setup:${schema}`]);
        const { rows } = await client.query<UserRow>(
          `INSERT INTO ${s}.users (id, email, name, password_hash, role)
           SELECT $1, $2, $3, $4, $5 WHERE NOT EXISTS (SELECT 1 FROM ${s}.users)
           RETURNING ${cols}`,
          [randomBytes(12).toString('base64url'), input.email, input.name, input.passwordHash, input.role],
        );
        await client.query('COMMIT');
        return rows[0] && toUser(rows[0]);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async list(): Promise<User[]> {
      const { rows } = await pool.query<UserRow>(`SELECT ${cols} FROM ${s}.users ORDER BY lower(name), lower(email)`);
      return rows.map(toUser);
    },

    async get(id: string): Promise<User | undefined> {
      const { rows } = await pool.query<UserRow>(`SELECT ${cols} FROM ${s}.users WHERE id = $1`, [id]);
      return rows[0] && toUser(rows[0]);
    },

    /** Undefined when the email is taken. */
    async create(input: NewUser): Promise<User | undefined> {
      try {
        const { rows } = await pool.query<UserRow>(
          `INSERT INTO ${s}.users (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING ${cols}`,
          [randomBytes(12).toString('base64url'), input.email, input.name, input.passwordHash, input.role],
        );
        return toUser(rows[0]!);
      } catch (err) {
        if ((err as { code?: string }).code === '23505') return undefined;
        throw err;
      }
    },

    /** Changes the given fields; disabling also ends the user's sessions. Undefined when there is no such user. */
    async update(id: string, change: { name?: string; role?: Role; disabled?: boolean }): Promise<User | undefined> {
      const { rows } = await pool.query<UserRow>(
        `UPDATE ${s}.users SET name = coalesce($2, name), role = coalesce($3, role), disabled = coalesce($4, disabled)
         WHERE id = $1 RETURNING ${cols}`,
        [id, change.name ?? null, change.role ?? null, change.disabled ?? null],
      );
      if (rows[0] && change.disabled) await pool.query(`DELETE FROM ${s}.sessions WHERE user_id = $1`, [id]);
      return rows[0] && toUser(rows[0]);
    },

    /** With the password hash, for sign-in only. */
    async findForLogin(email: string): Promise<(User & { passwordHash: string }) | undefined> {
      const { rows } = await pool.query<UserRow>(`SELECT ${cols} FROM ${s}.users WHERE lower(email) = lower($1)`, [email]);
      return rows[0] && { ...toUser(rows[0]), passwordHash: rows[0].password_hash };
    },

    async passwordHash(id: string): Promise<string | undefined> {
      const { rows } = await pool.query<{ password_hash: string }>(`SELECT password_hash FROM ${s}.users WHERE id = $1`, [id]);
      return rows[0]?.password_hash;
    },

    async setPassword(id: string, passwordHash: string): Promise<void> {
      await pool.query(`UPDATE ${s}.users SET password_hash = $2 WHERE id = $1`, [id, passwordHash]);
    },

    /** Returns the cookie token. Also records the sign-in time. */
    async createSession(userId: string): Promise<string> {
      const token = randomBytes(32).toString('base64url');
      await pool.query(
        `WITH u AS (UPDATE ${s}.users SET last_login_at = now() WHERE id = $2)
         INSERT INTO ${s}.sessions (id, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))`,
        [sessionId(token), userId, sessionDays],
      );
      return token;
    },

    /**
     * The signed-in user for a cookie token, or undefined when the session is unknown, expired or the
     * account is disabled. Sliding expiry: a session used again moves its end date, at most once an hour.
     */
    async sessionUser(token: string): Promise<User | undefined> {
      const { rows } = await pool.query<UserRow & { refresh: boolean }>(
        `SELECT ${cols.split(', ').map((c) => `u.${c}`).join(', ')},
                se.expires_at < now() + make_interval(days => $2) - interval '1 hour' AS refresh
         FROM ${s}.sessions se JOIN ${s}.users u ON u.id = se.user_id
         WHERE se.id = $1 AND se.expires_at > now() AND NOT u.disabled`,
        [sessionId(token), sessionDays],
      );
      const row = rows[0];
      if (!row) return undefined;
      if (row.refresh) {
        await pool.query(`UPDATE ${s}.sessions SET expires_at = now() + make_interval(days => $2) WHERE id = $1`, [sessionId(token), sessionDays]);
      }
      return toUser(row);
    },

    async deleteSession(token: string): Promise<void> {
      await pool.query(`DELETE FROM ${s}.sessions WHERE id = $1`, [sessionId(token)]);
    },

    /** Signs a user out everywhere except, optionally, the session with this token. */
    async deleteSessions(userId: string, exceptToken?: string): Promise<void> {
      await pool.query(`DELETE FROM ${s}.sessions WHERE user_id = $1 AND id <> $2`, [userId, exceptToken ? sessionId(exceptToken) : '']);
    },

    async deleteExpiredSessions(): Promise<number> {
      const { rowCount } = await pool.query(`DELETE FROM ${s}.sessions WHERE expires_at <= now()`);
      return rowCount ?? 0;
    },
  };
}

export type UserStore = ReturnType<typeof userStore>;

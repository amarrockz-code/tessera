import type pg from 'pg';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function quoteSchema(schema: string): string {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`app: schema "${schema}" must be lower-case letters, digits and _`);
  return `"${schema}"`;
}

/**
 * The app's own tables, beside store-postgres' dashboards and datasources in the same schema and
 * tracked separately in app_migrations. Never edit one that has shipped; add the next. `$s` is the quoted schema.
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE $s.users (
     id text PRIMARY KEY,
     email text NOT NULL,
     name text NOT NULL,
     password_hash text NOT NULL,
     role text NOT NULL CHECK (role IN ('viewer', 'editor', 'admin')),
     disabled boolean NOT NULL DEFAULT false,
     created_at timestamptz NOT NULL DEFAULT now(),
     last_login_at timestamptz
   );
   CREATE UNIQUE INDEX users_email ON $s.users (lower(email));
   CREATE TABLE $s.sessions (
     id text PRIMARY KEY,
     user_id text NOT NULL REFERENCES $s.users (id) ON DELETE CASCADE,
     created_at timestamptz NOT NULL DEFAULT now(),
     expires_at timestamptz NOT NULL
   );
   CREATE INDEX sessions_user ON $s.sessions (user_id);`,
  // Folders, stars and recent views. Rows go when their dashboard (store-postgres' table) or user goes.
  `CREATE TABLE $s.folders (
     id text PRIMARY KEY,
     title text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now()
   );
   CREATE UNIQUE INDEX folders_title ON $s.folders (lower(title));
   CREATE TABLE $s.dashboard_folders (
     uid text PRIMARY KEY REFERENCES $s.dashboards (uid) ON DELETE CASCADE,
     folder_id text NOT NULL REFERENCES $s.folders (id)
   );
   CREATE INDEX dashboard_folders_folder ON $s.dashboard_folders (folder_id);
   CREATE TABLE $s.stars (
     user_id text NOT NULL REFERENCES $s.users (id) ON DELETE CASCADE,
     uid text NOT NULL REFERENCES $s.dashboards (uid) ON DELETE CASCADE,
     created_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, uid)
   );
   CREATE TABLE $s.recent (
     user_id text NOT NULL REFERENCES $s.users (id) ON DELETE CASCADE,
     uid text NOT NULL REFERENCES $s.dashboards (uid) ON DELETE CASCADE,
     viewed_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_id, uid)
   );`,
];

export const LATEST_APP_MIGRATION = MIGRATIONS.length;

/** Applies pending app migrations in one transaction, under an advisory lock. Returns the versions applied. */
export async function migrateApp(pool: pg.Pool, schema: string): Promise<number[]> {
  const s = quoteSchema(schema);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tessera.app.migrate:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${s}`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${s}.app_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const { rows } = await client.query<{ v: number | null }>(`SELECT max(version) AS v FROM ${s}.app_migrations`);
    const current = rows[0]?.v ?? 0;
    if (current > MIGRATIONS.length) {
      throw new Error(`app: schema "${schema}" is at app migration ${current}, newer than this version (${MIGRATIONS.length})`);
    }
    const applied: number[] = [];
    for (let v = current + 1; v <= MIGRATIONS.length; v++) {
      await client.query(MIGRATIONS[v - 1]!.replaceAll('$s', s));
      await client.query(`INSERT INTO ${s}.app_migrations (version) VALUES ($1)`, [v]);
      applied.push(v);
    }
    await client.query('COMMIT');
    return applied;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

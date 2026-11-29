import type pg from 'pg';

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function quoteSchema(schema: string): string {
  if (!SCHEMA_NAME.test(schema)) throw new Error(`store-postgres: schema "${schema}" must be lower-case letters, digits and _`);
  return `"${schema}"`;
}

/** Applied in order; never edit one that has shipped, add the next instead. `$s` is the quoted schema. */
const MIGRATIONS: string[] = [
  `CREATE TABLE $s.dashboards (
     uid text PRIMARY KEY,
     title text NOT NULL,
     version integer NOT NULL,
     data jsonb NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now(),
     updated_by text
   );
   CREATE TABLE $s.dashboard_versions (
     uid text NOT NULL REFERENCES $s.dashboards (uid) ON DELETE CASCADE,
     version integer NOT NULL,
     data jsonb NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     created_by text,
     message text,
     PRIMARY KEY (uid, version)
   );
   CREATE TABLE $s.datasources (
     id text PRIMARY KEY,
     type text NOT NULL,
     name text NOT NULL,
     config jsonb NOT NULL,
     secrets jsonb NOT NULL DEFAULT '{}',
     created_at timestamptz NOT NULL DEFAULT now(),
     updated_at timestamptz NOT NULL DEFAULT now()
   );`,
];

export const LATEST_MIGRATION = MIGRATIONS.length;

/**
 * Creates the schema and applies pending migrations in one transaction. An advisory lock lets
 * several app instances start at once. Returns the versions applied by this call.
 */
export async function migrate(pool: pg.Pool, schema = 'tessera'): Promise<number[]> {
  const s = quoteSchema(schema);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`tessera.migrate:${schema}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${s}`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${s}.schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const { rows } = await client.query<{ v: number | null }>(`SELECT max(version) AS v FROM ${s}.schema_migrations`);
    const current = rows[0]?.v ?? 0;
    if (current > MIGRATIONS.length) {
      throw new Error(`store-postgres: schema "${schema}" is at migration ${current}, newer than this package (${MIGRATIONS.length})`);
    }
    const applied: number[] = [];
    for (let v = current + 1; v <= MIGRATIONS.length; v++) {
      await client.query(MIGRATIONS[v - 1]!.replaceAll('$s', s));
      await client.query(`INSERT INTO ${s}.schema_migrations (version) VALUES ($1)`, [v]);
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

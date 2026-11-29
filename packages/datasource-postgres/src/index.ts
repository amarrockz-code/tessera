import pg from 'pg';
import Cursor from 'pg-cursor';
import type { DataFrame, Field, FieldType } from '@tesserajs/core';
import {
  interpolateSql,
  postgresDialect,
  SafeQueryError,
  type DatasourceInstance,
  schemaFromRows,
  type DatasourcePlugin,
  type QueryContext,
  type TestResult,
} from '@tesserajs/server';

/** Columns the editor's autocomplete gets at most; information_schema lists only what the role can read. */
const SCHEMA_LIMIT = 5_000;
const SCHEMA_SQL = `SELECT CASE WHEN table_schema = ANY (current_schemas(false)) THEN table_name ELSE table_schema || '.' || table_name END,
  column_name, data_type
FROM information_schema.columns
WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_schema NOT LIKE 'pg\\_%'
ORDER BY 1, ordinal_position
LIMIT ${SCHEMA_LIMIT}`;

export interface PostgresConfig {
  host: string;
  port?: number;
  database: string;
  /** Must be a read-only role; testConnection fails otherwise. */
  user: string;
  password?: string;
  ssl?: boolean | { rejectUnauthorized?: boolean };
  /** Pool size, separate from the host app's own pool. Default 4. */
  maxConnections?: number;
  /** Default 10,000 ms. */
  statementTimeoutMs?: number;
  /** Queries returning more rows fail. Default 10,000. */
  rowLimit?: number;
}

export interface PostgresQuery {
  rawSql: string;
}

const DEFAULTS = { maxConnections: 4, statementTimeoutMs: 10_000, rowLimit: 10_000 };

// pg type OIDs
const NUMBER_OIDS = new Set([20, 21, 23, 26, 700, 701, 1700]);
const TIME_OIDS = new Set([1082, 1114, 1184]);
const STRING_OIDS = new Set([18, 19, 25, 1042, 1043, 2950]);
const BOOL_OID = 16;

function fieldType(oid: number): FieldType {
  if (NUMBER_OIDS.has(oid)) return 'number';
  if (TIME_OIDS.has(oid)) return 'time';
  if (STRING_OIDS.has(oid)) return 'string';
  if (oid === BOOL_OID) return 'boolean';
  return 'other';
}

function convert(type: FieldType, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (type === 'number') return typeof v === 'number' ? v : Number(v); // int8 and numeric arrive as strings
  if (type === 'time') return v instanceof Date ? v.getTime() : Date.parse(String(v));
  return v;
}

function intIn(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`postgres: ${name} must be an integer from ${min} to ${max}`);
  return v;
}

/** Counts tables the role could write to (owner, grants, or inherited), plus superuser status. */
const WRITE_CHECK_SQL = `
SELECT
  (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser,
  (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND (has_table_privilege(c.oid, 'INSERT') OR has_table_privilege(c.oid, 'UPDATE')
        OR has_table_privilege(c.oid, 'DELETE') OR has_table_privilege(c.oid, 'TRUNCATE'))) AS writable`;

const plugin: DatasourcePlugin<PostgresConfig, PostgresQuery> = {
  type: 'postgres',
  secretFields: ['password'],
  configSchema: {
    type: 'object',
    required: ['host', 'database', 'user'],
    properties: {
      host: { type: 'string' },
      port: { type: 'integer', default: 5432 },
      database: { type: 'string' },
      user: { type: 'string', description: 'A read-only role' },
      password: { type: 'string', format: 'password' },
      ssl: { type: 'boolean' },
      maxConnections: { type: 'integer', minimum: 1, maximum: 20, default: DEFAULTS.maxConnections },
      statementTimeoutMs: { type: 'integer', minimum: 100, maximum: 300_000, default: DEFAULTS.statementTimeoutMs },
      rowLimit: { type: 'integer', minimum: 1, maximum: 1_000_000, default: DEFAULTS.rowLimit },
    },
  },
  querySchema: {
    type: 'object',
    required: ['rawSql'],
    properties: { rawSql: { type: 'string', format: 'sql' } },
  },

  create(config): DatasourceInstance<PostgresQuery> {
    const maxConnections = intIn(config.maxConnections, DEFAULTS.maxConnections, 1, 20, 'maxConnections');
    const timeoutMs = intIn(config.statementTimeoutMs, DEFAULTS.statementTimeoutMs, 100, 300_000, 'statementTimeoutMs');
    const rowLimit = intIn(config.rowLimit, DEFAULTS.rowLimit, 1, 1_000_000, 'rowLimit');

    const pool = new pg.Pool({
      host: config.host,
      port: config.port ?? 5432,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl,
      max: maxConnections,
      application_name: 'tessera',
    });
    pool.on('error', () => {}); // idle client errors; the next query reports the failure

    return {
      async query(q, ctx) {
        const { text, values } = interpolateSql(q.rawSql, ctx, postgresDialect);
        return [await runReadOnly(pool, text, values, { timeoutMs, rowLimit, signal: ctx.signal })];
      },

      async schema(signal) {
        const f = await runReadOnly(pool, SCHEMA_SQL, [], { timeoutMs, rowLimit: SCHEMA_LIMIT, signal });
        const [t, c, d] = f.fields.map((x) => x.values.map(String));
        return schemaFromRows((t ?? []).map((name, i) => [name, c![i]!, d![i]!]));
      },

      async testConnection(): Promise<TestResult> {
        let client: pg.PoolClient | undefined;
        try {
          client = await pool.connect();
          const { rows } = await client.query<{ superuser: boolean; writable: number }>(WRITE_CHECK_SQL);
          const row = rows[0];
          if (!row) return { ok: false, message: 'Could not read role privileges' };
          if (row.superuser) return { ok: false, message: `Role "${config.user}" is a superuser; use a read-only role` };
          if (row.writable > 0) {
            return { ok: false, message: `Role "${config.user}" can write to ${row.writable} table(s); use a read-only role` };
          }
          return { ok: true, message: 'Connected with a read-only role' };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        } finally {
          client?.release();
        }
      },

      dispose: () => pool.end(),
    };
  },
};

export default plugin;

async function runReadOnly(
  pool: pg.Pool,
  text: string,
  values: unknown[],
  opts: { timeoutMs: number; rowLimit: number; signal: AbortSignal },
): Promise<DataFrame> {
  if (opts.signal.aborted) throw new SafeQueryError('Query cancelled');
  const client = await pool.connect();
  const cancel = () => {
    // Runs on a separate connection; the cancelled query then fails and is cleaned up below.
    pool.query('SELECT pg_cancel_backend($1)', [(client as unknown as { processID: number }).processID]).catch(() => {});
  };
  opts.signal.addEventListener('abort', cancel, { once: true });
  let failed: Error | undefined;
  try {
    // The read-only transaction is the control: writes fail even inside functions.
    await client.query('BEGIN READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${opts.timeoutMs}`);
    // A cursor uses the extended protocol, which accepts exactly one statement.
    const cursor = client.query(new Cursor(text, values, { rowMode: 'array' }));
    const { rows, fields } = await new Promise<{ rows: unknown[][]; fields: pg.FieldDef[] }>((resolve, reject) => {
      cursor.read(opts.rowLimit + 1, (err, rows, result) => (err ? reject(err) : resolve({ rows: rows as unknown[][], fields: result.fields })));
    });
    await cursor.close();
    await client.query('ROLLBACK');
    if (rows.length > opts.rowLimit) {
      throw new SafeQueryError(`Query returned more than ${opts.rowLimit} rows; aggregate or narrow it`);
    }
    return toFrame(fields, rows);
  } catch (err) {
    failed = err as Error;
    if (opts.signal.aborted) throw new SafeQueryError('Query cancelled');
    throw err;
  } finally {
    opts.signal.removeEventListener('abort', cancel);
    if (failed && !(failed instanceof SafeQueryError)) {
      // Unknown transaction state: discard the connection instead of returning it to the pool.
      client.release(true);
    } else {
      client.release();
    }
  }
}

function toFrame(defs: pg.FieldDef[], rows: unknown[][]): DataFrame {
  const fields: Field[] = defs.map((d, col) => {
    const type = fieldType(d.dataTypeID);
    return { name: d.name, type, values: rows.map((r) => convert(type, r[col])) };
  });
  return { fields };
}

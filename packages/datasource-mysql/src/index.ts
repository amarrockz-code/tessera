import mysql from 'mysql2';
import type { DataFrame, Field, FieldType } from '@tesserajs/core';
import {
  interpolateSql,
  mysqlDialect,
  SafeQueryError,
  type DatasourceInstance,
  schemaFromRows,
  type DatasourcePlugin,
  type TestResult,
} from '@tesserajs/server';

/** Columns the editor's autocomplete gets at most; information_schema lists only what the role can read. */
const SCHEMA_LIMIT = 5_000;
const SCHEMA_SQL = `SELECT table_name AS t, column_name AS c, data_type AS d
FROM information_schema.columns
WHERE table_schema = DATABASE()
ORDER BY table_name, ordinal_position
LIMIT ${SCHEMA_LIMIT}`;

export interface MysqlConfig {
  host: string;
  port?: number;
  database: string;
  /** Should hold only SELECT (and SHOW VIEW); testConnection fails otherwise. */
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

export interface MysqlQuery {
  rawSql: string;
}

const DEFAULTS = { maxConnections: 4, statementTimeoutMs: 10_000, rowLimit: 10_000 };

// mysql2 column type codes (mysql2/lib/constants/types)
const NUMBER_TYPES = new Set([0, 1, 2, 3, 4, 5, 8, 9, 13, 246]);
const TIME_TYPES = new Set([7, 10, 12, 14]);
const STRING_TYPES = new Set([15, 247, 248, 253, 254]);
const BLOB_TYPES = new Set([249, 250, 251, 252]);
const BINARY_CHARSET = 63;

interface ColumnDef {
  name: string;
  columnType: number;
  characterSet: number;
}

function fieldType(c: ColumnDef): FieldType {
  if (NUMBER_TYPES.has(c.columnType)) return 'number';
  if (TIME_TYPES.has(c.columnType)) return 'time';
  // TEXT columns arrive as BLOB types with a text charset.
  if ((STRING_TYPES.has(c.columnType) || BLOB_TYPES.has(c.columnType)) && c.characterSet !== BINARY_CHARSET) return 'string';
  return 'other';
}

function convert(type: FieldType, v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (type === 'number') return typeof v === 'number' ? v : Number(v); // BIGINT and DECIMAL can arrive as strings
  if (type === 'time') return v instanceof Date ? v.getTime() : Date.parse(String(v));
  return v;
}

function intIn(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`mysql: ${name} must be an integer from ${min} to ${max}`);
  return v;
}

/**
 * Privileges a dashboard role may hold. Anything else (INSERT, UPDATE, DELETE, CREATE,
 * DROP, FILE, EXECUTE, SUPER, admin privileges...) fails testConnection. EXECUTE is
 * excluded because SQL SECURITY DEFINER procedures run with their owner's rights.
 */
const READ_PRIVILEGES = new Set(['USAGE', 'SELECT', 'SHOW VIEW', 'SHOW DATABASES', 'PROCESS', 'REPLICATION CLIENT']);

/** Returns the privileges in SHOW GRANTS output that are not read-only, or roles that cannot be checked. */
export function writePrivileges(grants: string[]): string[] {
  const bad: string[] = [];
  for (const g of grants) {
    const m = /^GRANT (.+?) ON .+ TO /s.exec(g);
    if (!m) {
      // "GRANT `role`@`%` TO ..." : role privileges are not listed, so they cannot be verified.
      if (/^GRANT /.test(g)) bad.push('a granted role (grant SELECT directly instead)');
      continue;
    }
    // Column grants look like "SELECT (`a`, `b`)": drop the column lists before splitting.
    for (const p of m[1]!.replace(/\([^)]*\)/g, '').split(',')) {
      const name = p.trim().toUpperCase();
      if (!READ_PRIVILEGES.has(name)) bad.push(name);
    }
    if (/ WITH GRANT OPTION\s*$/i.test(g)) bad.push('GRANT OPTION');
  }
  return [...new Set(bad)];
}

/** Statements a panel may run. A convenience check: the read-only session is the control. */
const READ_STATEMENT = /^(?:SELECT|WITH|SHOW|DESC|DESCRIBE|EXPLAIN|TABLE|VALUES|\()/i;

function stripLeadingComments(sql: string): string {
  let s = sql.trimStart();
  for (;;) {
    if (s.startsWith('--') || s.startsWith('#')) {
      const nl = s.indexOf('\n');
      s = nl < 0 ? '' : s.slice(nl + 1).trimStart();
    } else if (s.startsWith('/*') && !s.startsWith('/*!')) {
      const end = s.indexOf('*/');
      s = end < 0 ? '' : s.slice(end + 2).trimStart();
    } else return s;
  }
}

const plugin: DatasourcePlugin<MysqlConfig, MysqlQuery> = {
  type: 'mysql',
  secretFields: ['password'],
  configSchema: {
    type: 'object',
    required: ['host', 'database', 'user'],
    properties: {
      host: { type: 'string' },
      port: { type: 'integer', default: 3306 },
      database: { type: 'string' },
      user: { type: 'string', description: 'A user with SELECT only' },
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

  create(config): DatasourceInstance<MysqlQuery> {
    const maxConnections = intIn(config.maxConnections, DEFAULTS.maxConnections, 1, 20, 'maxConnections');
    const timeoutMs = intIn(config.statementTimeoutMs, DEFAULTS.statementTimeoutMs, 100, 300_000, 'statementTimeoutMs');
    const rowLimit = intIn(config.rowLimit, DEFAULTS.rowLimit, 1, 1_000_000, 'rowLimit');

    const pool = mysql.createPool({
      host: config.host,
      port: config.port ?? 3306,
      database: config.database,
      user: config.user,
      password: config.password,
      ssl: config.ssl === true ? {} : config.ssl === false ? undefined : config.ssl,
      connectionLimit: maxConnections,
      multipleStatements: false,
      timezone: 'Z',
      dateStrings: false,
      supportBigNumbers: true,
      decimalNumbers: true,
      connectAttributes: { program_name: 'tessera' },
    });
    // Every connection is read-only for its whole life. A session default (not just the
    // current transaction) matters in MySQL: DDL commits implicitly and would otherwise
    // run in a fresh, writable transaction.
    pool.on('connection', (conn) => {
      conn.query(`SET SESSION time_zone = '+00:00', SESSION transaction_read_only = 1, SESSION max_execution_time = ${timeoutMs}`);
    });

    return {
      async query(q, ctx) {
        const { text, values } = interpolateSql(q.rawSql, ctx, mysqlDialect);
        if (!READ_STATEMENT.test(stripLeadingComments(text))) {
          throw new SafeQueryError('Only SELECT, WITH, SHOW, DESCRIBE and EXPLAIN statements can run');
        }
        return [await runReadOnly(pool, text, values, { timeoutMs, rowLimit, signal: ctx.signal })];
      },

      async schema(signal) {
        const f = await runReadOnly(pool, SCHEMA_SQL, [], { timeoutMs, rowLimit: SCHEMA_LIMIT, signal });
        const [t, c, d] = f.fields.map((x) => x.values.map(String));
        return schemaFromRows((t ?? []).map((name, i) => [name, c![i]!, d![i]!]));
      },

      async testConnection(): Promise<TestResult> {
        try {
          const rows = await poolQuery<Record<string, string>[]>(pool, 'SHOW GRANTS FOR CURRENT_USER()');
          const bad = writePrivileges(rows.map((r) => Object.values(r)[0]!));
          if (bad.length) return { ok: false, message: `User "${config.user}" has ${bad.join(', ')}; use a user with SELECT only` };
          return { ok: true, message: 'Connected with a read-only user' };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : String(err) };
        }
      },

      dispose: () => new Promise<void>((resolve) => pool.end(() => resolve())),
    };
  },
};

export default plugin;

function poolQuery<T>(pool: mysql.Pool, sql: string, values: unknown[] = []): Promise<T> {
  return new Promise((resolve, reject) => pool.query(sql, values, (err, rows) => (err ? reject(err) : resolve(rows as T))));
}

function connQuery(conn: mysql.PoolConnection, sql: string): Promise<void> {
  return new Promise((resolve, reject) => conn.query(sql, (err) => (err ? reject(err) : resolve())));
}

async function runReadOnly(
  pool: mysql.Pool,
  text: string,
  values: unknown[],
  opts: { timeoutMs: number; rowLimit: number; signal: AbortSignal },
): Promise<DataFrame> {
  if (opts.signal.aborted) throw new SafeQueryError('Query cancelled');
  const conn = await new Promise<mysql.PoolConnection>((resolve, reject) => pool.getConnection((err, c) => (err ? reject(err) : resolve(c))));
  // KILL QUERY runs on another connection; the running query then fails and is cleaned up below.
  const kill = () => {
    pool.query('KILL QUERY ?', [conn.threadId], () => {});
  };
  let reason: SafeQueryError | undefined;
  const onAbort = () => {
    reason = new SafeQueryError('Query cancelled');
    kill();
  };
  opts.signal.addEventListener('abort', onAbort, { once: true });
  // max_execution_time covers SELECTs on the server; this backstop covers anything else.
  const backstop = setTimeout(() => {
    reason = new SafeQueryError(`Query timed out after ${opts.timeoutMs} ms`);
    kill();
  }, opts.timeoutMs + 1_000);

  let clean = false;
  try {
    await connQuery(conn, 'START TRANSACTION READ ONLY');
    // execute() uses a server-side prepared statement: values are bound, never spliced in.
    const { rows, fields } = await new Promise<{ rows: unknown[][]; fields: ColumnDef[] }>((resolve, reject) => {
      const rows: unknown[][] = [];
      let fields: ColumnDef[] = [];
      let settled = false;
      const cmd = conn.execute({ sql: text, values: values as never, rowsAsArray: true });
      cmd.on('fields', (f: ColumnDef[]) => (fields = f));
      cmd.on('result', (row: unknown) => {
        if (settled) return;
        if (Array.isArray(row)) rows.push(row);
        if (rows.length > opts.rowLimit) {
          settled = true;
          reason = new SafeQueryError(`Query returned more than ${opts.rowLimit} rows; aggregate or narrow it`);
          kill();
          reject(reason);
        }
      });
      cmd.on('error', (err: Error) => {
        if (!settled) reject(err);
        settled = true;
      });
      cmd.on('end', () => {
        if (!settled) resolve({ rows, fields });
        settled = true;
      });
    });
    await connQuery(conn, 'ROLLBACK');
    clean = true;
    return toFrame(fields, rows);
  } catch (err) {
    if (reason) throw reason;
    if (isTimeout(err)) throw new SafeQueryError(`Query timed out after ${opts.timeoutMs} ms`);
    throw err;
  } finally {
    clearTimeout(backstop);
    opts.signal.removeEventListener('abort', onAbort);
    // Unknown state (open transaction, a pending KILL): discard instead of returning to the pool.
    if (clean && !reason) conn.release();
    else conn.destroy();
  }
}

/** ER_QUERY_TIMEOUT: max_execution_time exceeded. */
function isTimeout(err: unknown): boolean {
  return (err as { errno?: number } | null)?.errno === 3024;
}

function toFrame(defs: ColumnDef[], rows: unknown[][]): DataFrame {
  const fields: Field[] = defs.map((d, col) => {
    const type = fieldType(d);
    return { name: d.name, type, values: rows.map((r) => convert(type, r[col])) };
  });
  return { fields };
}

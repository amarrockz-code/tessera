import pg from 'pg';
import { migrateDashboard, type Dashboard } from '@tesserajs/core';
import {
  UID_PATTERN,
  VersionConflictError,
  type DashboardVersionInfo,
  type DatasourceInput,
  type DatasourceStore,
  type DatasourceSummary,
  type SaveOptions,
  type SecretKeyring,
  type StoredDatasource,
  type WritableDashboardStore,
} from '@tesserajs/server';
import { quoteSchema, migrate as runMigrations } from './migrations.js';

export { LATEST_MIGRATION } from './migrations.js';

export interface PostgresStoreOptions {
  /** A pool you manage. The role needs read and write access to the store's schema only. */
  pool?: pg.Pool;
  /** Used when no pool is given; the store then owns the pool and close() ends it. */
  connectionString?: string;
  /** Default "tessera". */
  schema?: string;
  /** Required for datasources: their secrets are sealed with it. See createKeyring. */
  keyring?: SecretKeyring;
}

export type PostgresStore = WritableDashboardStore &
  DatasourceStore & {
    /** Re-seals every secret not under the keyring's current key. Returns how many were re-sealed. */
    reencryptSecrets(): Promise<number>;
    close(): Promise<void>;
  };

/** Runs pending migrations; the same as `tessera migrate`. */
export async function migrate(options: Pick<PostgresStoreOptions, 'pool' | 'connectionString' | 'schema'>): Promise<number[]> {
  const pool = options.pool ?? new pg.Pool({ connectionString: options.connectionString, max: 1 });
  try {
    return await runMigrations(pool, options.schema);
  } finally {
    if (!options.pool) await pool.end();
  }
}

interface DatasourceRow {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  updated_at: Date;
}

export function postgresStore(options: PostgresStoreOptions): PostgresStore {
  if (!options.pool && !options.connectionString) throw new Error('store-postgres: pass pool or connectionString');
  const schema = options.schema ?? 'tessera';
  const s = quoteSchema(schema);
  const pool = options.pool ?? new pg.Pool({ connectionString: options.connectionString, max: 4 });

  const missingTables = (err: unknown) =>
    (err as { code?: string }).code === '42P01'
      ? new Error(`store-postgres: tables missing in schema "${schema}"; run \`tessera migrate\``)
      : err;

  async function query<R extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
    try {
      return (await pool.query<R>(sql, params)).rows;
    } catch (err) {
      throw missingTables(err);
    }
  }

  async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw missingTables(err);
    } finally {
      client.release();
    }
  }

  const ring = () => {
    if (!options.keyring) throw new Error('store-postgres: datasources need a keyring (TESSERA_SECRET_KEYS)');
    return options.keyring;
  };
  const context = (id: string, field: string) => `datasource:${id}:${field}`;
  const summary = (r: DatasourceRow): DatasourceSummary => ({
    id: r.id, type: r.type, name: r.name, config: r.config,
    secretFields: Object.keys(r.secrets).sort(), updatedAt: r.updated_at.toISOString(),
  });

  return {
    async list() {
      const rows = await query<{ data: Dashboard }>(`SELECT data FROM ${s}.dashboards ORDER BY title, uid`);
      return rows.map((r) => r.data);
    },

    async get(uid) {
      const rows = await query<{ data: Dashboard }>(`SELECT data FROM ${s}.dashboards WHERE uid = $1`, [uid]);
      return rows[0]?.data;
    },

    async save(input, { expectedVersion, userId, message }: SaveOptions) {
      const d = migrateDashboard(input);
      if (!UID_PATTERN.test(d.uid)) throw new Error('Dashboard uid must be 1-64 letters, digits, _ or -');
      if (typeof d.title !== 'string' || !d.title.trim()) throw new Error('Dashboard needs a title');
      if (!Number.isInteger(expectedVersion) || expectedVersion < 0) throw new Error('expectedVersion must be 0 or a saved version');

      try {
        return await tx(async (c) => {
          const cur = await c.query<{ version: number }>(`SELECT version FROM ${s}.dashboards WHERE uid = $1 FOR UPDATE`, [d.uid]);
          const current = cur.rows[0]?.version ?? null;
          if ((current ?? 0) !== expectedVersion) throw new VersionConflictError(current);
          const saved: Dashboard = { ...d, version: expectedVersion + 1 };
          if (current === null) {
            await c.query(
              `INSERT INTO ${s}.dashboards (uid, title, version, data, updated_by) VALUES ($1, $2, $3, $4, $5)`,
              [d.uid, d.title, saved.version, saved, userId ?? null],
            );
          } else {
            await c.query(
              `UPDATE ${s}.dashboards SET title = $2, version = $3, data = $4, updated_by = $5, updated_at = now() WHERE uid = $1`,
              [d.uid, d.title, saved.version, saved, userId ?? null],
            );
          }
          await c.query(
            `INSERT INTO ${s}.dashboard_versions (uid, version, data, created_by, message) VALUES ($1, $2, $3, $4, $5)`,
            [d.uid, saved.version, saved, userId ?? null, message ?? null],
          );
          return saved;
        });
      } catch (err) {
        // Two creates of the same uid at once: the loser sees the winner's version 1.
        if ((err as { code?: string }).code === '23505' && expectedVersion === 0) throw new VersionConflictError(1);
        throw err;
      }
    },

    async delete(uid) {
      const rows = await query(`DELETE FROM ${s}.dashboards WHERE uid = $1 RETURNING uid`, [uid]);
      return rows.length > 0;
    },

    async versions(uid) {
      const rows = await query<{ version: number; created_at: Date; created_by: string | null; message: string | null }>(
        `SELECT version, created_at, created_by, message FROM ${s}.dashboard_versions WHERE uid = $1 ORDER BY version DESC`,
        [uid],
      );
      return rows.map((r): DashboardVersionInfo => ({
        version: r.version, createdAt: r.created_at.toISOString(), createdBy: r.created_by, message: r.message,
      }));
    },

    async getVersion(uid, version) {
      const rows = await query<{ data: Dashboard }>(
        `SELECT data FROM ${s}.dashboard_versions WHERE uid = $1 AND version = $2`,
        [uid, version],
      );
      return rows[0]?.data;
    },

    async listDatasources() {
      const rows = await query<DatasourceRow>(`SELECT id, type, name, config, secrets, updated_at FROM ${s}.datasources ORDER BY name, id`);
      return rows.map(summary);
    },

    async getDatasource(id) {
      const rows = await query<DatasourceRow>(`SELECT id, type, name, config, secrets, updated_at FROM ${s}.datasources WHERE id = $1`, [id]);
      const r = rows[0];
      if (!r) return undefined;
      const k = ring();
      const secrets = Object.fromEntries(Object.entries(r.secrets).map(([f, v]) => [f, k.decrypt(v, context(r.id, f))]));
      return { id: r.id, type: r.type, name: r.name, config: r.config, secrets, updatedAt: r.updated_at.toISOString() } satisfies StoredDatasource;
    },

    async saveDatasource({ id, type, name, config, secrets = {} }: DatasourceInput) {
      if (!UID_PATTERN.test(id)) throw new Error('Datasource id must be 1-64 letters, digits, _ or -');
      if (!type || !name?.trim()) throw new Error('Datasource needs a type and a name');
      const k = ring();
      return tx(async (c) => {
        const cur = await c.query<{ secrets: Record<string, string> }>(`SELECT secrets FROM ${s}.datasources WHERE id = $1 FOR UPDATE`, [id]);
        const sealed = { ...(cur.rows[0]?.secrets ?? {}) };
        for (const [field, value] of Object.entries(secrets)) {
          if (value === null) delete sealed[field];
          else sealed[field] = k.encrypt(value, context(id, field));
        }
        const { rows } = await c.query<DatasourceRow>(
          `INSERT INTO ${s}.datasources (id, type, name, config, secrets) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO UPDATE SET type = $2, name = $3, config = $4, secrets = $5, updated_at = now()
           RETURNING id, type, name, config, secrets, updated_at`,
          [id, type, name, config, sealed],
        );
        return summary(rows[0]!);
      });
    },

    async deleteDatasource(id) {
      const rows = await query(`DELETE FROM ${s}.datasources WHERE id = $1 RETURNING id`, [id]);
      return rows.length > 0;
    },

    async reencryptSecrets() {
      const k = ring();
      return tx(async (c) => {
        const { rows } = await c.query<{ id: string; secrets: Record<string, string> }>(`SELECT id, secrets FROM ${s}.datasources FOR UPDATE`);
        let count = 0;
        for (const r of rows) {
          const next: Record<string, string> = {};
          let changed = false;
          for (const [f, v] of Object.entries(r.secrets)) {
            if (k.keyId(v) === k.currentKeyId) next[f] = v;
            else { next[f] = k.encrypt(k.decrypt(v, context(r.id, f)), context(r.id, f)); changed = true; count++; }
          }
          if (changed) await c.query(`UPDATE ${s}.datasources SET secrets = $2 WHERE id = $1`, [r.id, next]);
        }
        return count;
      });
    },

    async close() {
      if (!options.pool) await pool.end();
    },
  };
}

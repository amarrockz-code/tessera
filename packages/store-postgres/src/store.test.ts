import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Dashboard } from '@tesserajs/core';
import { createKeyring, generateSecretKey, VersionConflictError } from '@tesserajs/server';
import { LATEST_MIGRATION, migrate, postgresStore } from './index.js';

/**
 * Runs against a real Postgres (TESSERA_TEST_PG_URL) in a throwaway schema it drops afterwards.
 * Skipped when unset.
 */
const url = process.env.TESSERA_TEST_PG_URL;
const schema = `tessera_store_test_${Math.random().toString(36).slice(2, 8)}`;

const dash = (uid: string, title = 'Traffic'): Dashboard => ({
  uid, title, schemaVersion: 1, time: { from: 'now-6h', to: 'now' }, variables: [],
  panels: [{ id: 1, type: 'stat', title: 'Visits', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: 'pg', targets: [{ refId: 'A', rawSql: 'SELECT 1' }] }],
});

describe.skipIf(!url)('postgres store (live)', () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const k1 = generateSecretKey();
  const k2 = generateSecretKey();
  const store = postgresStore({ pool, schema, keyring: createKeyring(`k1:${k1}`) });

  beforeAll(async () => {
    expect(await migrate({ pool, schema })).toEqual([1]);
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('migrate is idempotent and safe to run concurrently', async () => {
    const results = await Promise.all([migrate({ pool, schema }), migrate({ pool, schema })]);
    expect(results).toEqual([[], []]);
    const { rows } = await pool.query(`SELECT max(version)::int AS v FROM "${schema}".schema_migrations`);
    expect(rows[0].v).toBe(LATEST_MIGRATION);
  });

  it('says to run migrate when the tables are missing', async () => {
    const bare = postgresStore({ pool, schema: 'tessera_not_migrated' });
    await expect(bare.list()).rejects.toThrow('run `tessera migrate`');
  });

  it('creates, updates and keeps every version', async () => {
    const v1 = await store.save(dash('traffic'), { expectedVersion: 0, userId: 'u1', message: 'first' });
    expect(v1.version).toBe(1);
    const v2 = await store.save({ ...v1, title: 'Site traffic' }, { expectedVersion: 1, userId: 'u2' });
    expect(v2.version).toBe(2);

    expect(await store.get('traffic')).toMatchObject({ title: 'Site traffic', version: 2 });
    expect((await store.list()).map((d) => d.uid)).toContain('traffic');
    const versions = await store.versions('traffic');
    expect(versions.map((v) => [v.version, v.createdBy, v.message])).toEqual([[2, 'u2', null], [1, 'u1', 'first']]);
    expect(await store.getVersion('traffic', 1)).toMatchObject({ title: 'Traffic', version: 1 });
    expect(await store.getVersion('traffic', 9)).toBeUndefined();
  });

  it('refuses stale saves and duplicate creates', async () => {
    await store.save(dash('stale'), { expectedVersion: 0 });
    await store.save(dash('stale', 'Edit A'), { expectedVersion: 1 });
    const err = await store.save(dash('stale', 'Edit B'), { expectedVersion: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(VersionConflictError);
    expect((err as VersionConflictError).currentVersion).toBe(2);
    await expect(store.save(dash('stale'), { expectedVersion: 0 })).rejects.toBeInstanceOf(VersionConflictError);
    await expect(store.save(dash('nope'), { expectedVersion: 3 })).rejects.toBeInstanceOf(VersionConflictError);
    expect((await store.get('stale'))!.title).toBe('Edit A');
  });

  it('lets exactly one of two concurrent creates win', async () => {
    const results = await Promise.allSettled([
      store.save(dash('race', 'A'), { expectedVersion: 0 }),
      store.save(dash('race', 'B'), { expectedVersion: 0 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(VersionConflictError);
    expect(await store.versions('race')).toHaveLength(1);
  });

  it('validates what it saves', async () => {
    await expect(store.save(dash('bad uid!'), { expectedVersion: 0 })).rejects.toThrow('uid');
    await expect(store.save(dash('untitled', ' '), { expectedVersion: 0 })).rejects.toThrow('title');
    await expect(store.save({ ...dash('old'), schemaVersion: 99 }, { expectedVersion: 0 })).rejects.toThrow('newer');
  });

  it('deletes a dashboard with its history', async () => {
    await store.save(dash('gone'), { expectedVersion: 0 });
    expect(await store.delete('gone')).toBe(true);
    expect(await store.get('gone')).toBeUndefined();
    expect(await store.versions('gone')).toEqual([]);
    expect(await store.delete('gone')).toBe(false);
  });

  it('stores datasource secrets sealed and returns them only from getDatasource', async () => {
    const summary = await store.saveDatasource({
      id: 'pg', type: 'postgres', name: 'Main DB', config: { host: 'db', database: 'app', user: 'ro' }, secrets: { password: 'hunter2' },
    });
    expect(summary).toMatchObject({ id: 'pg', secretFields: ['password'], config: { host: 'db' } });
    expect(JSON.stringify(summary)).not.toContain('hunter2');
    expect(JSON.stringify(await store.listDatasources())).not.toContain('hunter2');

    const { rows } = await pool.query(`SELECT secrets::text AS s FROM "${schema}".datasources WHERE id = 'pg'`);
    expect(rows[0].s).not.toContain('hunter2');
    expect(rows[0].s).toContain('tsk1:k1:');

    expect((await store.getDatasource('pg'))!.secrets).toEqual({ password: 'hunter2' });
  });

  it('keeps an unchanged secret, replaces a new one, clears a null', async () => {
    await store.saveDatasource({ id: 'rd', type: 'redis', name: 'Cache', config: {}, secrets: { password: 'a', token: 't' } });
    await store.saveDatasource({ id: 'rd', type: 'redis', name: 'Cache 2', config: { db: 1 }, secrets: { token: null } });
    expect((await store.getDatasource('rd'))!).toMatchObject({ name: 'Cache 2', config: { db: 1 }, secrets: { password: 'a' } });
    await store.saveDatasource({ id: 'rd', type: 'redis', name: 'Cache 2', config: {}, secrets: { password: 'b' } });
    expect((await store.getDatasource('rd'))!.secrets).toEqual({ password: 'b' });
  });

  it('refuses a sealed secret copied onto another datasource', async () => {
    await store.saveDatasource({ id: 'victim', type: 'postgres', name: 'V', config: {}, secrets: { password: 'p' } });
    await pool.query(
      `UPDATE "${schema}".datasources SET secrets = (SELECT secrets FROM "${schema}".datasources WHERE id = 'pg') WHERE id = 'victim'`,
    );
    await expect(store.getDatasource('victim')).rejects.toThrow('could not be decrypted');
    await store.deleteDatasource('victim');
  });

  it('rotates keys', async () => {
    const rotated = postgresStore({ pool, schema, keyring: createKeyring(`k2:${k2},k1:${k1}`) });
    expect(await rotated.reencryptSecrets()).toBe(2); // pg.password and rd.password
    expect(await rotated.reencryptSecrets()).toBe(0);
    const onlyNew = postgresStore({ pool, schema, keyring: createKeyring(`k2:${k2}`) });
    expect((await onlyNew.getDatasource('pg'))!.secrets).toEqual({ password: 'hunter2' });
    await expect(store.getDatasource('pg')).rejects.toThrow('key "k2", which is not in the keyring');
  });

  it('deletes datasources and needs a keyring for them', async () => {
    expect(await store.deleteDatasource('rd')).toBe(true);
    expect(await store.getDatasource('rd')).toBeUndefined();
    const noKeys = postgresStore({ pool, schema });
    await expect(noKeys.saveDatasource({ id: 'x', type: 'postgres', name: 'X', config: {} })).rejects.toThrow('keyring');
  });
});

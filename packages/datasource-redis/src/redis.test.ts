import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataFrame, ResolvedVariable } from '@tesserajs/core';
import type { QueryContext } from '@tesserajs/server';
import plugin, { expandKey, type RedisConfig, type RedisQuery } from './index.js';

const ctx = (vars: Record<string, ResolvedVariable> = {}, extra: Partial<QueryContext> = {}): QueryContext => ({
  timeRange: { from: 1_000, to: 5_000 },
  intervalMs: 1_000,
  maxDataPoints: 100,
  vars,
  signal: new AbortController().signal,
  ...extra,
});
const values = (...v: string[]): ResolvedVariable => ({ kind: 'values', values: v, multi: v.length > 1 });

describe('expandKey', () => {
  it('expands multi-value variables into every combination', () => {
    expect(expandKey('bull:${q}:$s', ctx({ q: values('a', 'b'), s: values('wait', 'failed') }), 10)).toEqual([
      'bull:a:wait', 'bull:a:failed', 'bull:b:wait', 'bull:b:failed',
    ]);
  });

  it('rejects unsafe values, unknown variables, a missing scope and too many keys', () => {
    expect(() => expandKey('k:$q', ctx({ q: values('a:b') }), 10)).toThrow(/not allowed/);
    expect(() => expandKey('k:$q', ctx({ q: values('*') }), 10)).toThrow(/not allowed/);
    expect(() => expandKey('k:$nope', ctx(), 10)).toThrow(/Unknown variable/);
    expect(() => expandKey('t:$__scope:k', ctx(), 10)).toThrow(/scope/);
    expect(expandKey('t:$__scope:k', ctx({}, { scope: 7 }), 10)).toEqual(['t:7:k']);
    expect(() => expandKey('$a$b', ctx({ a: values('1', '2', '3'), b: values('1', '2') }), 5)).toThrow(/more than 5/);
  });
});

/** RedisQuery without refId, kept a union. */
type Body = RedisQuery extends infer T ? (T extends unknown ? Omit<T, 'refId'> : never) : never;

const url = process.env.TESSERA_TEST_REDIS_URL;

describe.skipIf(!url)('live Redis', () => {
  const admin = new Redis(url!);
  const make = (c: Partial<RedisConfig> = {}) => plugin.create({ url: url!, keyPrefix: 'app:', ...c });
  const inst = make({ allowServerInfo: true });
  const run = (q: Body, c = ctx()) => inst.query({ refId: 'A', ...q } as RedisQuery, c);
  const col = (f: DataFrame, i: number) => f.fields[i]!.values;

  beforeAll(async () => {
    await admin.flushdb();
    await admin.rpush('app:q:a:wait', 'j1', 'j2', 'j3');
    await admin.rpush('app:q:b:wait', 'j4');
    await admin.zadd('app:q:a:failed', 1_500, 'j9', 9_000, 'j8');
    await admin.hset('app:q:a:meta', { concurrency: '4', name: 'alpha' });
    await admin.sadd('app:tags', 'x', 'y');
    await admin.set('app:count', '42');
    await admin.set('other:secret', 'nope');
    await admin.xadd('app:events', '2000-0', 'event', 'done', 'ms', '12');
    await admin.xadd('app:events', '4000-0', 'event', 'failed', 'ms', '30');
    await admin.xadd('app:events', '8000-0', 'event', 'done', 'ms', '5');
  });
  afterAll(async () => {
    await admin.flushdb();
    await admin.call('ACL', 'DELUSER', 'tessera_test_ro');
    admin.disconnect();
    await inst.dispose();
  });

  it('runs scalar commands, numbers as numbers', async () => {
    const [f] = await run({ mode: 'command', command: 'GET', key: 'app:count' });
    expect(f!.fields[0]).toEqual({ name: 'value', type: 'number', values: [42] });
    const [z] = await run({ mode: 'command', command: 'ZCOUNT', key: 'app:q:a:failed', min: '$__from', max: '$__to' });
    expect(col(z!, 0)).toEqual([1]);
  });

  it('returns rows for hashes, lists, sorted sets and sets', async () => {
    expect((await run({ mode: 'command', command: 'HGETALL', key: 'app:q:a:meta' }))[0]!.fields.map((f) => f.values)).toEqual([
      ['concurrency', 'name'], ['4', 'alpha'],
    ]);
    expect(col((await run({ mode: 'command', command: 'LRANGE', key: 'app:q:a:wait', limit: 2 }))[0]!, 0)).toEqual(['j1', 'j2']);
    const [z] = await run({ mode: 'command', command: 'ZRANGE', key: 'app:q:a:failed', rev: true });
    expect([col(z!, 0), col(z!, 1)]).toEqual([['j8', 'j9'], [9_000, 1_500]]);
    expect(col((await run({ mode: 'command', command: 'SMEMBERS', key: 'app:tags' }))[0]!, 0).sort()).toEqual(['x', 'y']);
  });

  it('reads stream entries inside the time range as a time series', async () => {
    const [f] = await run({ mode: 'command', command: 'XRANGE', key: 'app:events' });
    expect(f!.fields).toEqual([
      { name: 'time', type: 'time', values: [2_000, 4_000] },
      { name: 'event', type: 'string', values: ['done', 'failed'] },
      { name: 'ms', type: 'number', values: [12, 30] },
    ]);
  });

  it('runs a per-key command over expanded keys and scans', async () => {
    const [k] = await run({ mode: 'keys', command: 'LLEN', key: 'app:q:$queue:wait' }, ctx({ queue: values('a', 'b') }));
    expect([col(k!, 0), col(k!, 1)]).toEqual([['app:q:a:wait', 'app:q:b:wait'], [3, 1]]);
    const [s] = await run({ mode: 'scan', pattern: 'app:q:*:wait', command: 'LLEN' });
    expect([col(s!, 0), col(s!, 1)]).toEqual([['app:q:a:wait', 'app:q:b:wait'], [3, 1]]);
    const [t] = await run({ mode: 'scan', pattern: 'app:q:a:*' });
    expect(col(t!, 1)).toEqual(['zset', 'hash', 'list']);
  });

  it('keeps every key and pattern under the prefix', async () => {
    await expect(run({ mode: 'command', command: 'GET', key: 'other:secret' })).rejects.toThrow(/start with "app:"/);
    await expect(run({ mode: 'scan', pattern: '*' })).rejects.toThrow(/start with "app:"/);
    await expect(run({ mode: 'scan', pattern: 'app*' })).rejects.toThrow(/start with "app:"/);
  });

  it('refuses commands outside the allowlist', async () => {
    for (const command of ['SET', 'DEL', 'FLUSHDB', 'EVAL', 'KEYS', 'CONFIG']) {
      await expect(run({ mode: 'command', command: command as 'GET', key: 'app:count' })).rejects.toThrow(/not allowed/);
    }
    expect(await admin.get('app:count')).toBe('42');
  });

  it('caps rows and keys', async () => {
    const small = make({ rowLimit: 1, maxKeys: 1 });
    await expect(small.query({ refId: 'A', mode: 'command', command: 'HGETALL', key: 'app:q:a:meta' }, ctx())).rejects.toThrow(/more than 1/);
    await expect(small.query({ refId: 'A', mode: 'scan', pattern: 'app:q:*' }, ctx())).rejects.toThrow(/More than 1 keys/);
    await expect(small.query({ refId: 'A', mode: 'command', command: 'XRANGE', key: 'app:events' }, ctx())).rejects.toThrow(/More than 1 stream/);
    await small.dispose();
  });

  it('scopes keys through $__scope in the prefix', async () => {
    await admin.set('t:7:hits', '3');
    await admin.set('t:8:hits', '99');
    const scoped = make({ keyPrefix: 't:$__scope:' });
    const q = { refId: 'A', mode: 'command', command: 'GET', key: 't:$__scope:hits' } as const;
    expect(col((await scoped.query(q, ctx({}, { scope: 7 })))[0]!, 0)).toEqual([3]);
    await expect(scoped.query({ ...q, key: 't:8:hits' }, ctx({}, { scope: 7 }))).rejects.toThrow(/start with "t:7:"/);
    await scoped.dispose();
  });

  it('gates server info', async () => {
    expect(col((await run({ mode: 'info', section: 'dbsize' }))[0]!, 0)[0]).toBeGreaterThan(0);
    const plain = make();
    await expect(plain.query({ refId: 'A', mode: 'info' }, ctx())).rejects.toThrow(/turned off/);
    await plain.dispose();
  });

  it('testConnection flags users that can write and passes read-only ACL users', async () => {
    expect((await inst.testConnection()).ok).toBe(false);
    const u = new URL(url!);
    u.username = 'tessera_test_ro';
    u.password = 'test-pass';
    const acl = ['ACL', 'SETUSER', 'tessera_test_ro', 'reset', 'on', '>test-pass', '~app:*', '+@read', '+ping', '+client|info', '+acl|whoami', '+acl|dryrun'];

    // Without +select the connection stays on database 0.
    await admin.call('ACL', ...acl.slice(1));
    const noSelect = plugin.create({ url: u.toString(), keyPrefix: 'app:' });
    expect((await noSelect.testConnection()).message).toMatch(/grant the ACL user \+select/);
    await noSelect.dispose();

    await admin.call('ACL', ...acl.slice(1), '+select');
    const ro = plugin.create({ url: u.toString(), keyPrefix: 'app:' });
    expect(await ro.testConnection()).toEqual({ ok: true, message: 'Connected as "tessera_test_ro" (read-only)' });
    expect(col((await ro.query({ refId: 'A', mode: 'command', command: 'GET', key: 'app:count' }, ctx()))[0]!, 0)).toEqual([42]);
    await ro.dispose();
  });
});

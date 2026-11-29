import { Redis } from 'ioredis';
import type { DataFrame, Field } from '@tesserajs/core';
import {
  SafeQueryError,
  type DatasourceInstance,
  type DatasourcePlugin,
  type QueryContext,
  type TestResult,
} from '@tesserajs/server';

export interface RedisConfig {
  /** redis://user:password@host:6379/0. Use an ACL user limited to read commands and the key prefix. */
  url: string;
  /**
   * Every key a query reads must start with this, e.g. 'bull:' or 'tenant:$__scope:'.
   * $__scope is the host user's scope. No glob characters. Default '' (the whole database).
   */
  keyPrefix?: string;
  /** Per command, and the time budget of a SCAN. Default 5,000 ms. */
  commandTimeoutMs?: number;
  /** Results with more rows fail. Default 1,000. */
  rowLimit?: number;
  /** SCAN patterns or expanded key lists matching more keys fail. Default 1,000. */
  maxKeys?: number;
  /** Allows INFO and DBSIZE, which describe the whole server, not just the prefix. Default false. */
  allowServerInfo?: boolean;
}

/** Commands run once per key in 'keys' and 'scan' queries; each returns one value. */
export const PER_KEY_COMMANDS = ['GET', 'STRLEN', 'TTL', 'TYPE', 'EXISTS', 'LLEN', 'SCARD', 'ZCARD', 'HLEN', 'XLEN', 'PFCOUNT', 'HGET', 'ZCOUNT'] as const;
export type PerKeyCommand = (typeof PER_KEY_COMMANDS)[number];
/** Commands for 'command' queries: any per-key command or one that returns rows. */
export const COMMANDS = [...PER_KEY_COMMANDS, 'HGETALL', 'HMGET', 'LRANGE', 'ZRANGE', 'SMEMBERS', 'XRANGE'] as const;
export type Command = (typeof COMMANDS)[number];

interface CommonArgs {
  refId: string;
  /** HGET: the hash field. */
  field?: string;
  /** HMGET: the hash fields. */
  fields?: string[];
  /** ZCOUNT: score bounds: a number, '(' + number, '-inf', '+inf', '$__from' or '$__to' (epoch ms). */
  min?: string;
  max?: string;
  /** LRANGE, ZRANGE: rows to return, capped at rowLimit. ZRANGE: rev for highest scores first. */
  limit?: number;
  rev?: boolean;
}

/**
 * Key templates take $var / ${var} and $__scope. Variable values may only use letters,
 * digits, '_', '.' and '-', so they can never add ':' segments or glob characters.
 */
export type RedisQuery =
  /** One command on one key. XRANGE reads the stream entries inside the dashboard time range. */
  | (CommonArgs & { mode: 'command'; command: Command; key: string })
  /** A per-key command on every key the template expands to (multi-value variables): key, value rows. */
  | (CommonArgs & { mode: 'keys'; command: PerKeyCommand; key: string })
  /** A per-key command on every key matching a glob pattern (TYPE if omitted): key, value rows. */
  | (CommonArgs & { mode: 'scan'; pattern: string; command?: PerKeyCommand })
  /** INFO section as key, value rows, or DBSIZE when section is 'dbsize'. Needs allowServerInfo. */
  | { refId: string; mode: 'info'; section?: string };

const SAFE_VALUE = /^[A-Za-z0-9_.-]+$/;
const GLOB = /[*?[\]\\]/;
const SCORE = /^(\(?-?\d+(\.\d+)?|[-+]inf)$/;
const TOKEN = /\$\{(\w+)\}|\$(\w+)/g;

function intIn(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`redis: ${name} must be an integer from ${min} to ${max}`);
  return v;
}

/** Values a token stands for; every one is checked against SAFE_VALUE. */
function tokenValues(name: string, ctx: QueryContext): string[] {
  let values: string[];
  if (name === '__scope') {
    if (ctx.scope === undefined) throw new SafeQueryError('This datasource needs a user scope');
    values = [String(ctx.scope)];
  } else {
    if (!Object.hasOwn(ctx.vars, name)) throw new SafeQueryError(`Unknown variable $${name}`);
    const v = ctx.vars[name]!;
    values = v.kind === 'identifier' ? [v.value] : v.values.map(String);
  }
  for (const value of values) {
    if (!SAFE_VALUE.test(value)) throw new SafeQueryError(`Value of $${name} is not allowed in a Redis key`);
  }
  return values;
}

/** Every key a template stands for: the product of its multi-value variables. */
export function expandKey(template: string, ctx: QueryContext, maxKeys: number): string[] {
  let keys = [''];
  let last = 0;
  for (const m of template.matchAll(TOKEN)) {
    const literal = template.slice(last, m.index);
    const values = tokenValues(m[1] ?? m[2]!, ctx);
    keys = keys.flatMap((k) => values.map((v) => k + literal + v));
    if (keys.length > maxKeys) throw new SafeQueryError(`Query expands to more than ${maxKeys} keys`);
    last = m.index + m[0].length;
  }
  return keys.map((k) => k + template.slice(last));
}

function score(bound: string | undefined, fallback: string, ctx: QueryContext): string {
  if (bound === undefined) return fallback;
  if (bound === '$__from') return String(ctx.timeRange.from);
  if (bound === '$__to') return String(ctx.timeRange.to);
  if (!SCORE.test(bound)) throw new SafeQueryError('ZCOUNT bounds must be numbers, -inf, +inf, $__from or $__to');
  return bound;
}

/** One column; numeric when every value parses as a finite number. */
function column(name: string, values: unknown[]): Field {
  const present = values.filter((v) => v !== null && v !== undefined);
  const numeric = present.length > 0 && present.every((v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))));
  return numeric
    ? { name, type: 'number', values: values.map((v) => (v === null || v === undefined ? null : Number(v))) }
    : { name, type: 'string', values: values.map((v) => (v === null || v === undefined ? null : String(v))) };
}

function pairs(rows: Array<[string, unknown]>, keyName: string, valueName: string): DataFrame {
  return { fields: [column(keyName, rows.map((r) => r[0])), column(valueName, rows.map((r) => r[1]))] };
}

class RedisInstance implements DatasourceInstance<RedisQuery> {
  private readonly redis: Redis;
  private readonly prefixTemplate: string;
  private readonly timeoutMs: number;
  private readonly rowLimit: number;
  private readonly maxKeys: number;
  private readonly allowServerInfo: boolean;
  private readonly db: number;

  constructor(config: RedisConfig) {
    if (typeof config.url !== 'string' || !/^rediss?:\/\//.test(config.url)) throw new Error('redis: url must start with redis:// or rediss://');
    this.prefixTemplate = config.keyPrefix ?? '';
    if (GLOB.test(this.prefixTemplate)) throw new Error('redis: keyPrefix must not contain glob characters');
    this.timeoutMs = intIn(config.commandTimeoutMs, 5_000, 100, 60_000, 'commandTimeoutMs');
    this.rowLimit = intIn(config.rowLimit, 1_000, 1, 100_000, 'rowLimit');
    this.maxKeys = intIn(config.maxKeys, 1_000, 1, 100_000, 'maxKeys');
    this.allowServerInfo = config.allowServerInfo === true;
    this.db = Number(new URL(config.url).pathname.slice(1) || 0);
    this.redis = new Redis(config.url, {
      lazyConnect: true,
      commandTimeout: this.timeoutMs,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: true,
      connectionName: 'tessera',
    });
    this.redis.on('error', () => {}); // surfaced through the failing command instead
  }

  private prefix(ctx: QueryContext): string {
    const [p] = expandKey(this.prefixTemplate, ctx, 1);
    return p!;
  }

  /** Keys must sit under the prefix; this is the datasource's scope boundary. */
  private keys(template: string, ctx: QueryContext): string[] {
    if (typeof template !== 'string' || template === '') throw new SafeQueryError('Query needs a key');
    const prefix = this.prefix(ctx);
    const keys = expandKey(template, ctx, this.maxKeys);
    for (const k of keys) if (!k.startsWith(prefix)) throw new SafeQueryError(`Keys must start with "${prefix}"`);
    return keys;
  }

  async query(q: RedisQuery, ctx: QueryContext): Promise<DataFrame[]> {
    if (ctx.signal.aborted) throw new SafeQueryError('Query cancelled');
    if (!q || typeof q !== 'object') throw new SafeQueryError('Invalid Redis query');
    switch (q.mode) {
      case 'command': {
        if (!(COMMANDS as readonly string[]).includes(q.command)) throw new SafeQueryError(`Command ${String(q.command)} is not allowed`);
        const keys = this.keys(q.key, ctx);
        if (keys.length !== 1) throw new SafeQueryError('A command query needs exactly one key; use mode "keys" for several');
        return [await this.command(q, keys[0]!, ctx)];
      }
      case 'keys':
        return [await this.perKey(q, this.keys(q.key, ctx), ctx)];
      case 'scan':
        return [await this.perKey({ ...q, command: q.command ?? 'TYPE' }, await this.scan(q.pattern, ctx), ctx)];
      case 'info':
        return [await this.info(q.section)];
      default:
        throw new SafeQueryError('Redis query mode must be command, keys, scan or info');
    }
  }

  private perKeyArgs(command: PerKeyCommand, key: string, q: CommonArgs, ctx: QueryContext): string[] {
    if (!(PER_KEY_COMMANDS as readonly string[]).includes(command)) throw new SafeQueryError(`Command ${String(command)} is not allowed here`);
    if (command === 'HGET') {
      if (typeof q.field !== 'string') throw new SafeQueryError('HGET needs a field');
      return [key, q.field];
    }
    if (command === 'ZCOUNT') return [key, score(q.min, '-inf', ctx), score(q.max, '+inf', ctx)];
    return [key];
  }

  private async perKey(q: CommonArgs & { command: PerKeyCommand }, keys: string[], ctx: QueryContext): Promise<DataFrame> {
    if (keys.length === 0) return pairs([], 'key', 'value');
    const pipeline = this.redis.pipeline();
    for (const k of keys) pipeline.call(q.command, ...this.perKeyArgs(q.command, k, q, ctx));
    const out = (await pipeline.exec()) ?? [];
    const rows = keys.map((k, i): [string, unknown] => {
      const [err, value] = out[i] ?? [null, null];
      if (err) throw err;
      return [k, value];
    });
    return pairs(rows, 'key', 'value');
  }

  private async command(q: CommonArgs & { command: Command }, key: string, ctx: QueryContext): Promise<DataFrame> {
    const limit = Math.min(intIn(q.limit, this.rowLimit, 1, Number.MAX_SAFE_INTEGER, 'limit'), this.rowLimit);
    switch (q.command) {
      case 'HGETALL': {
        const size = Number(await this.redis.hlen(key));
        if (size > this.rowLimit) throw new SafeQueryError(`Hash has more than ${this.rowLimit} fields`);
        return pairs(Object.entries(await this.redis.hgetall(key)), 'field', 'value');
      }
      case 'HMGET': {
        const fields = q.fields;
        if (!Array.isArray(fields) || fields.length === 0 || !fields.every((f) => typeof f === 'string')) throw new SafeQueryError('HMGET needs fields');
        if (fields.length > this.rowLimit) throw new SafeQueryError(`More than ${this.rowLimit} fields`);
        const values = await this.redis.hmget(key, ...fields);
        return pairs(fields.map((f, i) => [f, values[i]]), 'field', 'value');
      }
      case 'LRANGE':
        return { fields: [column('value', await this.redis.lrange(key, 0, limit - 1))] };
      case 'ZRANGE': {
        const flat = await this.redis.call('ZRANGE', key, '0', String(limit - 1), ...(q.rev ? ['REV'] : []), 'WITHSCORES') as string[];
        const rows: Array<[string, unknown]> = [];
        for (let i = 0; i < flat.length; i += 2) rows.push([flat[i]!, flat[i + 1]]);
        return pairs(rows, 'member', 'score');
      }
      case 'SMEMBERS': {
        const members = new Set<string>();
        let cursor = '0';
        do {
          const [next, batch] = await this.redis.sscan(key, cursor, 'COUNT', 500);
          for (const m of batch) members.add(m);
          if (members.size > this.rowLimit) throw new SafeQueryError(`Set has more than ${this.rowLimit} members`);
          cursor = next;
        } while (cursor !== '0' && !ctx.signal.aborted);
        return { fields: [column('value', [...members])] };
      }
      case 'XRANGE': {
        // Stream ids start with the entry's epoch ms, so the dashboard time range maps onto them.
        const entries = await this.redis.xrange(key, String(ctx.timeRange.from), String(ctx.timeRange.to), 'COUNT', this.rowLimit + 1);
        if (entries.length > this.rowLimit) throw new SafeQueryError(`More than ${this.rowLimit} stream entries in this time range`);
        const names: string[] = [];
        const rows = entries.map(([id, kv]) => {
          const row = new Map<string, string>();
          for (let i = 0; i < kv.length; i += 2) {
            if (!names.includes(kv[i]!)) names.push(kv[i]!);
            row.set(kv[i]!, kv[i + 1]!);
          }
          return { time: Number(id.split('-')[0]), row };
        });
        return {
          fields: [
            { name: 'time', type: 'time', values: rows.map((r) => r.time) },
            ...names.map((n) => column(n, rows.map((r) => r.row.get(n) ?? null))),
          ],
        };
      }
      default: {
        const value = await this.redis.call(q.command, ...this.perKeyArgs(q.command, key, q, ctx));
        return { fields: [column('value', [value])] };
      }
    }
  }

  /** SCAN within the prefix, bounded by maxKeys and the time budget. */
  private async scan(pattern: string, ctx: QueryContext): Promise<string[]> {
    if (typeof pattern !== 'string' || pattern === '') throw new SafeQueryError('Scan needs a pattern');
    const prefix = this.prefix(ctx);
    const expanded = expandKey(pattern, ctx, this.maxKeys);
    if (expanded.length !== 1) throw new SafeQueryError('Scan patterns cannot use multi-value variables');
    const match = expanded[0]!;
    if (!match.startsWith(prefix)) throw new SafeQueryError(`Patterns must start with "${prefix}"`);
    const deadline = Date.now() + this.timeoutMs;
    const keys = new Set<string>();
    let cursor = '0';
    do {
      if (ctx.signal.aborted) throw new SafeQueryError('Query cancelled');
      if (Date.now() > deadline) throw new SafeQueryError('Scan took too long; use a narrower pattern');
      const [next, batch] = await this.redis.scan(cursor, 'MATCH', match, 'COUNT', 500);
      for (const k of batch) keys.add(k);
      if (keys.size > this.maxKeys) throw new SafeQueryError(`More than ${this.maxKeys} keys match`);
      cursor = next;
    } while (cursor !== '0');
    return [...keys].sort();
  }

  private async info(section: string | undefined): Promise<DataFrame> {
    if (!this.allowServerInfo) throw new SafeQueryError('Server info is turned off for this datasource');
    if (section === 'dbsize') return { fields: [column('value', [await this.redis.dbsize()])] };
    if (section !== undefined && !/^[a-z]+$/.test(section)) throw new SafeQueryError('Invalid INFO section');
    const text = section ? await this.redis.info(section) : await this.redis.info();
    const rows = text
      .split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#'))
      .map((l): [string, unknown] => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]);
    return pairs(rows, 'key', 'value');
  }

  async testConnection(): Promise<TestResult> {
    try {
      await this.redis.ping();
    } catch (err) {
      return { ok: false, message: `Cannot connect: ${(err as Error).message}` };
    }
    // An ACL user without +select silently stays on database 0.
    const info = String(await this.redis.call('CLIENT', 'INFO').catch(() => ''));
    const db = /\bdb=(\d+)/.exec(info)?.[1];
    if (db !== undefined && Number(db) !== this.db) {
      return { ok: false, message: `Connected to database ${db}, not ${this.db}: grant the ACL user +select` };
    }
    // ACL DRYRUN (Redis 7+) asks whether this user could write, without writing.
    try {
      const user = (await this.redis.call('ACL', 'WHOAMI')) as string;
      const probe = `${this.prefixTemplate.replace(/\$\{?__scope\}?/g, 'x')}tessera:probe`;
      const answer = String(await this.redis.call('ACL', 'DRYRUN', user, 'SET', probe, '1'));
      if (answer === 'OK') {
        return { ok: false, message: `Redis user "${user}" can write. Use an ACL user with read commands only (+@read) on ${this.prefixTemplate || 'the needed keys'}.` };
      }
      return { ok: true, message: `Connected as "${user}" (read-only)` };
    } catch {
      return { ok: true, message: 'Connected. Could not check write rights (ACL commands not allowed for this user)' };
    }
  }

  async dispose(): Promise<void> {
    this.redis.disconnect();
  }
}

const redisPlugin: DatasourcePlugin<RedisConfig, RedisQuery> = {
  type: 'redis',
  configSchema: {
    type: 'object',
    required: ['url'],
    properties: {
      url: { type: 'string', format: 'uri' },
      keyPrefix: { type: 'string' },
      commandTimeoutMs: { type: 'integer', minimum: 100, maximum: 60_000, default: 5_000 },
      rowLimit: { type: 'integer', minimum: 1, maximum: 100_000, default: 1_000 },
      maxKeys: { type: 'integer', minimum: 1, maximum: 100_000, default: 1_000 },
      allowServerInfo: { type: 'boolean', default: false },
    },
  },
  querySchema: {
    type: 'object',
    required: ['mode'],
    properties: {
      mode: { enum: ['command', 'keys', 'scan', 'info'] },
      command: { enum: [...COMMANDS] },
      key: { type: 'string' },
      pattern: { type: 'string' },
      field: { type: 'string' },
      fields: { type: 'array', items: { type: 'string' } },
      min: { type: 'string' },
      max: { type: 'string' },
      limit: { type: 'integer', minimum: 1 },
      rev: { type: 'boolean' },
      section: { type: 'string' },
    },
  },
  secretFields: ['url'],
  create: (config) => new RedisInstance(config),
};

export default redisPlugin;

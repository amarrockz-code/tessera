// Sample data for the demo: website visits and signups in Postgres, job queues in Redis.
// Run from the repo root: node apps/demo/seed.mjs. Safe to run again; it replaces only its own data.
//   DEMO_SEED_PG_URL (or DEMO_PG_URL)  a role that may create schema "web" in the demo database
//   DEMO_REDIS_URL                     a Redis database used only by the demo (e.g. redis://localhost:6379/14)
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import Redis from 'ioredis';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const pgUrl = process.env.DEMO_SEED_PG_URL ?? process.env.DEMO_PG_URL;
if (!pgUrl) throw new Error('Set DEMO_PG_URL (or DEMO_SEED_PG_URL) in tessera/.env');

// Fixed seed: every run makes the same shape of data, ending today.
const client = new pg.Client({ connectionString: pgUrl });
await client.connect();
await client.query(`
  BEGIN;
  DROP SCHEMA IF EXISTS web CASCADE;
  CREATE SCHEMA web;
  SELECT setseed(0.42);
  -- 60k visits over 90 days, growing towards today, busiest in the working day.
  CREATE TABLE web.visits AS
  SELECT (current_date - floor(power(random(), 1.6) * 90)::int)
           + make_interval(hours => least(23, (6 + random() * 9 + random() * 8)::int), mins => (random() * 59)::int) AS ts,
         (ARRAY['India','India','United States','United States','Germany','Brazil','Japan','United Kingdom'])[1 + floor(random() * 8)::int] AS country,
         (ARRAY['desktop','desktop','mobile','mobile','mobile','tablet'])[1 + floor(random() * 6)::int] AS device,
         (ARRAY['/','/','/','/pricing','/pricing','/docs','/docs','/docs/getting-started','/blog','/signup','/login','/changelog'])[1 + floor(random() * 12)::int] AS path,
         (5 + power(random(), 2) * 600)::int AS duration_s
  FROM generate_series(1, 60000);
  CREATE INDEX ON web.visits (ts);
  -- 3k signups over two years.
  CREATE TABLE web.signups AS
  SELECT (current_date - floor(power(random(), 1.3) * 730)::int) + make_interval(hours => (random() * 23)::int) AS ts,
         (ARRAY['free','free','free','free','pro','pro','team'])[1 + floor(random() * 7)::int] AS plan,
         (ARRAY['India','United States','United States','Germany','Brazil','Japan','United Kingdom'])[1 + floor(random() * 7)::int] AS country
  FROM generate_series(1, 3000);
  CREATE INDEX ON web.signups (ts);
  COMMIT;
`);
const { rows } = await client.query('SELECT (SELECT count(*) FROM web.visits) AS visits, (SELECT count(*) FROM web.signups) AS signups');
console.log(`Postgres: web.visits ${rows[0].visits} rows, web.signups ${rows[0].signups} rows`);
await client.end();

// BullMQ-style keys for four queues: an id counter, an event stream and a meta hash each.
if (process.env.DEMO_REDIS_URL) {
  const redis = new Redis(process.env.DEMO_REDIS_URL);
  const queues = { emails: 900, thumbnails: 2400, reports: 120, webhooks: 1600 };
  let seed = 42;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const now = Date.now();
  for (const [queue, jobs] of Object.entries(queues)) {
    const key = (k) => `bull:${queue}:${k}`;
    await redis.del(key('id'), key('events'), key('meta'));
    await redis.set(key('id'), String(jobs));
    await redis.hset(key('meta'), { opts: JSON.stringify({ attempts: 3, backoff: { type: 'exponential', delay: 1000 } }), version: 'bullmq:5' });
    // The last 300 events of the past week, oldest first (stream ids must increase).
    const times = Array.from({ length: 300 }, () => now - Math.floor(rand() * 7 * 86_400_000)).sort((a, b) => a - b);
    const multi = redis.multi();
    times.forEach((t, i) => {
      const event = rand() < 0.06 ? 'failed' : rand() < 0.5 ? 'active' : 'completed';
      multi.xadd(key('events'), `${t}-${i}`, 'event', event, 'jobId', String(jobs - 300 + i));
    });
    await multi.exec();
  }
  console.log(`Redis: queues ${Object.keys(queues).join(', ')}`);
  redis.disconnect();
}

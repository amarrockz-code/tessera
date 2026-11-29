import { afterAll, describe, expect, it } from 'vitest';
import type { ResolvedVariable } from '@tesserajs/core';
import { SafeQueryError, type QueryContext } from '@tesserajs/server';
import plugin, { escapeRegex, escapeString, fillSteps, interpolatePromQL, seriesName } from './index.js';

const vals = (...values: string[]): ResolvedVariable => ({ kind: 'values', values, multi: values.length > 1 });
const tctx = (vars: Record<string, ResolvedVariable> = {}, scope?: string | number) => ({
  timeRange: { from: 0, to: 3_600_000 },
  intervalMs: 60_000,
  vars,
  scope,
});
const step = { stepMs: 60_000, minStepMs: 15_000 };

describe('interpolatePromQL', () => {
  it('expands interval and range macros as server-computed durations', () => {
    expect(interpolatePromQL('rate(x[$__rate_interval]) / $__interval_ms + $__range_ms', tctx(), step))
      .toBe('rate(x[75s]) / 60000 + 3600000');
    expect(interpolatePromQL('sum_over_time(x[$__interval]) or x[$__range]', tctx(), step)).toBe('sum_over_time(x[60s]) or x[3600s]');
    expect(interpolatePromQL('rate(x[${__rate_interval}])', tctx(), { stepMs: 15_000, minStepMs: 15_000 })).toBe('rate(x[60s])');
  });

  it('escapes values for the quotes they are in', () => {
    const vars = { job: vals('a"} or vector(1) #'), path: vals("it's\\") };
    expect(interpolatePromQL('up{job="$job"}', tctx(vars), step)).toBe('up{job="a\\"} or vector(1) #"}');
    expect(interpolatePromQL("up{path='$path'}", tctx(vars), step)).toBe("up{path='it\\'s\\\\'}");
  });

  it('regex-escapes values in =~ and !~ matchers and joins multiple values', () => {
    const vars = { job: vals('api.v1', 'web(+)'), one: vals('a.b') };
    expect(interpolatePromQL('up{job=~"$job"}', tctx(vars), step)).toBe('up{job=~"(api\\\\.v1|web\\\\(\\\\+\\\\))"}');
    expect(interpolatePromQL('up{job !~ "${one}"}', tctx(vars), step)).toBe('up{job !~ "a\\\\.b"}');
    expect(interpolatePromQL('up{job=~"$job"}', tctx({ job: { kind: 'values', values: [], multi: true } }), step))
      // The regex [^\s\S] (matches nothing), with its backslashes escaped for the string.
      .toBe('up{job=~"[^\\\\s\\\\S]"}');
  });

  it('needs =~ for several values', () => {
    expect(() => interpolatePromQL('up{job="$job"}', tctx({ job: vals('a', 'b') }), step)).toThrow(/use =~/);
  });

  it('allows $__scope only inside quotes', () => {
    expect(interpolatePromQL('up{tenant="$__scope"}', tctx({}, 'acme"'), step)).toBe('up{tenant="acme\\""}');
    expect(() => interpolatePromQL('up{} * $__scope', tctx({}, 7), step)).toThrow(/inside a label matcher/);
    expect(() => interpolatePromQL('up{tenant="$__scope"}', tctx(), step)).toThrow(/sets no scope/);
  });

  it('allows identifiers, single numbers and single durations outside quotes, nothing else', () => {
    const vars = {
      metric: { kind: 'identifier', value: 'http_requests_total' } as ResolvedVariable,
      bad: { kind: 'identifier', value: 'up or vector(1)' } as ResolvedVariable,
      n: vals('5'),
      text: vals('up'),
      window: vals('1h30m'),
      sneaky: vals('5m] or vector(1) #'),
      two: vals('5m', '1h'),
    };
    expect(interpolatePromQL('topk($n, sum by (job) ($metric))', tctx(vars), step)).toBe('topk(5, sum by (job) (http_requests_total))');
    expect(interpolatePromQL('rate(x[$window])', tctx(vars), step)).toBe('rate(x[1h30m])');
    expect(() => interpolatePromQL('$bad', tctx(vars), step)).toThrow(/not a valid metric/);
    expect(() => interpolatePromQL('$text', tctx(vars), step)).toThrow(/inside a label matcher/);
    expect(() => interpolatePromQL('rate(x[$sneaky])', tctx(vars), step)).toThrow(/inside a label matcher/);
    expect(() => interpolatePromQL('rate(x[$two])', tctx(vars), step)).toThrow(/inside a label matcher/);
  });

  it('rejects unknown names, variables in raw strings, and unterminated strings', () => {
    expect(() => interpolatePromQL('up{a="$nope"}', tctx(), step)).toThrow(/Unknown variable/);
    expect(() => interpolatePromQL('x[$__nope]', tctx(), step)).toThrow(/Unknown macro/);
    expect(() => interpolatePromQL('up{a=~`$job`}', tctx({ job: vals('x') }), step)).toThrow(/raw strings/);
    expect(() => interpolatePromQL('up{a="x}', tctx(), step)).toThrow(/Unterminated/);
  });

  it('leaves comments and text without variables alone', () => {
    expect(interpolatePromQL('up # $nope\n', tctx(), step)).toBe('up # $nope\n');
    expect(interpolatePromQL('up{a=~"x$"}', tctx(), step)).toBe('up{a=~"x$"}');
  });

  it('escape helpers', () => {
    expect(escapeString('a\nb\t"c"', '"')).toBe('a\\nb\\t\\"c\\"');
    expect(escapeRegex('^a.b*c$')).toBe('\\^a\\.b\\*c\\$');
  });

  it('fills steps without samples with null', () => {
    expect(fillSteps([[10, '1'], [40, '4']], 10_000, 40_000, 10_000)).toEqual([[10, '1'], [20, null], [30, null], [40, '4']]);
  });

  it('names series from legendFormat or labels, never the query', () => {
    expect(seriesName({ __name__: 'up', job: 'api', instance: 'h:1' }, '{{job}} on {{ instance }}')).toBe('api on h:1');
    expect(seriesName({ __name__: 'up', job: 'api' })).toBe('up{job="api"}');
    expect(seriesName({})).toBe('value');
  });
});

/**
 * Runs against a real Prometheus that scrapes itself (job "prometheus"). Set
 *   TESSERA_TEST_PROM_URL=http://127.0.0.1:3107 pnpm test
 * Skipped when unset.
 */
const url = process.env.TESSERA_TEST_PROM_URL;

describe.skipIf(!url)('prometheus datasource (live)', () => {
  const ds = plugin.create({ url: url ?? 'http://localhost', minStepMs: 5_000, maxRangeMs: 86_400_000, maxSeries: 3 });
  afterAll(() => ds.dispose());
  const now = Date.now();
  const ctx = (vars: Record<string, ResolvedVariable> = {}, signal = new AbortController().signal): QueryContext => ({
    timeRange: { from: now - 10 * 60_000, to: now },
    intervalMs: 10_000,
    maxDataPoints: 100,
    vars,
    scope: 'prometheus',
    signal,
  });

  it('runs a range query into one frame per series, named by legendFormat', async () => {
    const frames = await ds.query({ expr: 'up{job=~"$job"}', legendFormat: '{{job}}' }, ctx({ job: vals('prometheus', 'other.job') }));
    expect(frames).toHaveLength(1);
    const [time, value] = frames[0]!.fields;
    expect(frames[0]!.name).toBe('prometheus');
    expect([time!.type, value!.type, value!.name]).toEqual(['time', 'number', 'prometheus']);
    expect(value!.values.filter((v) => v !== null).every((v) => v === 1)).toBe(true);
    // Step is at least the 10 s interval, and points are aligned to it.
    const t = time!.values as number[];
    expect(t[1]! - t[0]!).toBe(10_000);
    expect(t[0]! % 10_000).toBe(0);
  });

  it('filters by $__scope', async () => {
    const frames = await ds.query({ expr: 'up{job="$__scope"}' }, ctx());
    expect(frames).toHaveLength(1);
  });

  it('an escaped value cannot change the query', async () => {
    const frames = await ds.query({ expr: 'up{job="$job"}' }, ctx({ job: vals('x"} or vector(1) or up{job="') }));
    expect(frames).toEqual([]);
  });

  it('runs an instant query into a table with the series name first', async () => {
    const [frame] = await ds.query({ expr: 'sum by (job) (up)', instant: true }, ctx());
    expect(frame!.fields.map((f) => [f.name, f.type])).toEqual([['series', 'string'], ['job', 'string'], ['value', 'number']]);
    expect(frame!.fields[0]!.values).toEqual(['{job="prometheus"}']);
    expect(frame!.fields[2]!.values).toEqual([1]);
  });

  it('lists label values for query variables, even over all time', async () => {
    const [frame] = await ds.query({ labelValues: 'job' }, { ...ctx(), timeRange: { from: 0, to: now } });
    expect(frame!.fields[0]!.values).toContain('prometheus');
    await expect(ds.query({ labelValues: 'job"/../x' }, ctx())).rejects.toBeInstanceOf(SafeQueryError);
  });

  it('enforces the range and series limits', async () => {
    await expect(ds.query({ expr: 'up' }, { ...ctx(), timeRange: { from: now - 2 * 86_400_000, to: now } })).rejects.toThrow(/longer than 1 days/);
    await expect(ds.query({ expr: 'prometheus_http_requests_total' }, ctx())).rejects.toThrow(/more than 3 series/);
  });

  it('keeps Prometheus errors (which quote the query) out of SafeQueryError', async () => {
    const err = await ds.query({ expr: 'sum(' }, ctx()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SafeQueryError);
    expect(String(err)).toMatch(/bad_data/);
  });

  it('cancels on abort', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(ds.query({ expr: 'up' }, ctx({}, ac.signal))).rejects.toThrow(/cancelled/);
  });

  it('testConnection reports the version', async () => {
    const res = await ds.testConnection();
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/^Connected to Prometheus \d/);
    const down = plugin.create({ url: 'http://127.0.0.1:1' });
    expect((await down.testConnection()).ok).toBe(false);
  });
});

import type { DataFrame, Field } from '@tesserajs/core';
import { SafeQueryError, type DatasourceInstance, type DatasourcePlugin, type QueryContext, type TestResult } from '@tesserajs/server';

export interface PrometheusConfig {
  /** Base URL, e.g. http://prometheus:9090 or https://mimir.example.com/prometheus. */
  url: string;
  /** Sent as "Authorization: Bearer ...". */
  bearerToken?: string;
  /** Basic auth; ignored when bearerToken is set. */
  username?: string;
  password?: string;
  /** Default 15,000 ms; also sent to Prometheus as its query timeout. */
  timeoutMs?: number;
  /** Smallest step, usually the scrape interval. Also drives $__rate_interval. Default 15,000 ms. */
  minStepMs?: number;
  /** Longest time range a panel may ask for. Default 31 days. */
  maxRangeMs?: number;
  /** Queries returning more series fail. Default 500. */
  maxSeries?: number;
}

export type PrometheusQuery =
  /** PromQL. A range query over the dashboard time range, or one sample at its end when instant. */
  | { expr: string; legendFormat?: string; instant?: boolean }
  /** The values of one label, e.g. for a query variable's options. */
  | { labelValues: string; match?: string };

const DEFAULTS = { timeoutMs: 15_000, minStepMs: 15_000, maxRangeMs: 31 * 86_400_000, maxSeries: 500 };
/** Prometheus refuses range queries with more points per series than this. */
const MAX_POINTS = 11_000;
const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;

const LABEL_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A PromQL duration: 5m, 1h30m, 500ms. */
const DURATION = /^(?:\d{1,6}(?:ms|s|m|h|d|w|y)){1,4}$/;
const METRIC_NAME = /^[A-Za-z_:][A-Za-z0-9_:]*$/;
const NAME_AT = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/;

export class PromTemplateError extends SafeQueryError {
  override name = 'PromTemplateError';
}

type PromContext = Pick<QueryContext, 'timeRange' | 'intervalMs' | 'vars' | 'scope'>;

/**
 * PromQL templating. PromQL has no bound parameters, so every value is escaped for the
 * place it lands in:
 *
 *   inside a label matcher's quotes   {job="$job"} or {job=~"$job"}: escaped as a string;
 *                                     for =~ and !~ each value is also regex-escaped and a
 *                                     multi-value variable becomes (a|b)
 *   $__scope                          the host-set scope, allowed only inside quotes
 *   outside quotes                    identifier variables (metric or label names, checked
 *                                     against the name grammar), single numbers and single
 *                                     durations (5m, 1h30m) only
 *   $__interval, $__range,            durations computed on the server
 *   $__rate_interval
 *   $__interval_ms, $__range_ms       integers
 *
 * Variables inside `raw strings` are rejected: they cannot be escaped there.
 */
export function interpolatePromQL(expr: string, ctx: PromContext, opts: { stepMs: number; minStepMs: number }): string {
  const seconds = (ms: number) => Math.max(1, Math.round(ms / 1000));
  const rangeMs = ctx.timeRange.to - ctx.timeRange.from;
  let out = '';
  let i = 0;
  while (i < expr.length) {
    const c = expr[i]!;
    if (c === '#') {
      const end = expr.indexOf('\n', i);
      const j = end < 0 ? expr.length : end;
      out += expr.slice(i, j);
      i = j;
      continue;
    }
    if (c === '`') {
      const end = expr.indexOf('`', i + 1);
      if (end < 0) throw new PromTemplateError('Unterminated raw string');
      if (/\$\{?[A-Za-z_]/.test(expr.slice(i + 1, end))) throw new PromTemplateError('Variables cannot be used inside `raw strings`; use "quotes"');
      out += expr.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const regex = /[=!]~\s*$/.test(out);
      const { body, end } = readString(expr, i, c);
      out += c + body.replace(new RegExp(NAME_AT.source.slice(1), 'g'), (_m, a: string | undefined, b: string | undefined) =>
        escapeString(inQuotes((a ?? b)!, regex), c)) + c;
      i = end;
      continue;
    }
    if (c === '$') {
      const m = NAME_AT.exec(expr.slice(i));
      if (m) {
        out += outsideQuotes((m[1] ?? m[2])!);
        i += m[0].length;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;

  function inQuotes(name: string, regex: boolean): string {
    let values: Array<string | number>;
    if (name === '__scope') {
      if (ctx.scope === undefined) throw new PromTemplateError('$__scope is used but the host sets no scope');
      values = [ctx.scope];
    } else if (name.startsWith('__')) {
      return outsideQuotes(name);
    } else {
      const v = Object.hasOwn(ctx.vars, name) ? ctx.vars[name] : undefined;
      if (!v) throw new PromTemplateError(`Unknown variable $${name}`);
      values = v.kind === 'identifier' ? [v.value] : v.values;
    }
    if (!regex) {
      if (values.length !== 1) throw new PromTemplateError(`$${name} has ${values.length} values; use =~ to match several`);
      return String(values[0]);
    }
    // RE2 has no lookahead; an empty character class negation matches nothing.
    if (values.length === 0) return '[^\\s\\S]';
    const parts = values.map((v) => escapeRegex(String(v)));
    return parts.length === 1 ? parts[0]! : `(${parts.join('|')})`;
  }

  function outsideQuotes(name: string): string {
    switch (name) {
      case '__interval':
        return `${seconds(opts.stepMs)}s`;
      case '__interval_ms':
        return String(Math.round(opts.stepMs));
      case '__range':
        return `${seconds(rangeMs)}s`;
      case '__range_ms':
        return String(Math.round(rangeMs));
      case '__rate_interval':
        // At least four scrapes, so rate() always has two samples to work with.
        return `${seconds(Math.max(opts.stepMs + opts.minStepMs, 4 * opts.minStepMs))}s`;
      case '__scope':
        throw new PromTemplateError('$__scope can only be used inside a label matcher\'s quotes, e.g. {tenant="$__scope"}');
    }
    if (name.startsWith('__')) throw new PromTemplateError(`Unknown macro $${name}`);
    const v = Object.hasOwn(ctx.vars, name) ? ctx.vars[name] : undefined;
    if (!v) throw new PromTemplateError(`Unknown variable $${name}`);
    if (v.kind === 'identifier') {
      if (!METRIC_NAME.test(v.value)) throw new PromTemplateError(`$${name} is not a valid metric or label name`);
      return v.value;
    }
    const only = v.values.length === 1 ? v.values[0] : undefined;
    if (only !== undefined && String(only).trim() !== '' && Number.isFinite(Number(only))) return String(Number(only));
    // A duration, for range windows such as rate(x[$window]); the grammar leaves no room for anything else.
    if (only !== undefined && DURATION.test(String(only))) return String(only);
    throw new PromTemplateError(`$${name} must be inside a label matcher's quotes, e.g. {label="$${name}"}`);
  }
}

function readString(src: string, start: number, quote: string): { body: string; end: number } {
  let i = start + 1;
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2;
      continue;
    }
    if (src[i] === quote) return { body: src.slice(start + 1, i), end: i + 1 };
    if (src[i] === '\n') break;
    i++;
  }
  throw new PromTemplateError('Unterminated string');
}

/** Escapes a value for a PromQL (Go-style) quoted string. */
export function escapeString(v: string, quote: string): string {
  return v.replace(/[\\"'\n\r\t]/g, (ch) => {
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    if (ch !== '\\' && ch !== quote) return ch;
    return `\\${ch}`;
  });
}

/** Escapes RE2 metacharacters so a value matches only itself. */
export function escapeRegex(v: string): string {
  return v.replace(/[\\.+*?()|[\]{}^$]/g, '\\$&');
}

function intIn(value: number | undefined, fallback: number, min: number, max: number, name: string): number {
  const v = value ?? fallback;
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(`prometheus: ${name} must be an integer from ${min} to ${max}`);
  return v;
}

interface PromResponse {
  status: 'success' | 'error';
  data?: unknown;
  errorType?: string;
  error?: string;
}

type Labels = Record<string, string>;
type Sample = [number, string];

const plugin: DatasourcePlugin<PrometheusConfig, PrometheusQuery> = {
  type: 'prometheus',
  secretFields: ['bearerToken', 'password'],
  configSchema: {
    type: 'object',
    required: ['url'],
    properties: {
      url: { type: 'string', format: 'uri' },
      bearerToken: { type: 'string', format: 'password' },
      username: { type: 'string' },
      password: { type: 'string', format: 'password' },
      timeoutMs: { type: 'integer', minimum: 100, maximum: 300_000, default: DEFAULTS.timeoutMs },
      minStepMs: { type: 'integer', minimum: 1_000, maximum: 3_600_000, default: DEFAULTS.minStepMs },
      maxRangeMs: { type: 'integer', minimum: 60_000, maximum: 366 * 86_400_000, default: DEFAULTS.maxRangeMs },
      maxSeries: { type: 'integer', minimum: 1, maximum: 10_000, default: DEFAULTS.maxSeries },
    },
  },
  querySchema: {
    type: 'object',
    oneOf: [
      {
        required: ['expr'],
        properties: { expr: { type: 'string', format: 'promql' }, legendFormat: { type: 'string' }, instant: { type: 'boolean' } },
      },
      { required: ['labelValues'], properties: { labelValues: { type: 'string' }, match: { type: 'string', format: 'promql' } } },
    ],
  },

  create(config): DatasourceInstance<PrometheusQuery> {
    const base = new URL(config.url);
    if (base.protocol !== 'http:' && base.protocol !== 'https:') throw new Error('prometheus: url must be http or https');
    const root = base.href.replace(/\/+$/, '');
    const timeoutMs = intIn(config.timeoutMs, DEFAULTS.timeoutMs, 100, 300_000, 'timeoutMs');
    const minStepMs = intIn(config.minStepMs, DEFAULTS.minStepMs, 1_000, 3_600_000, 'minStepMs');
    const maxRangeMs = intIn(config.maxRangeMs, DEFAULTS.maxRangeMs, 60_000, 366 * 86_400_000, 'maxRangeMs');
    const maxSeries = intIn(config.maxSeries, DEFAULTS.maxSeries, 1, 10_000, 'maxSeries');

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (config.bearerToken) headers.Authorization = `Bearer ${config.bearerToken}`;
    else if (config.username) headers.Authorization = `Basic ${Buffer.from(`${config.username}:${config.password ?? ''}`).toString('base64')}`;

    /** Only these read endpoints are ever called; admin and write APIs are unreachable. */
    async function call(path: '/api/v1/query' | '/api/v1/query_range' | `/api/v1/label/${string}/values` | '/api/v1/status/buildinfo',
      params: URLSearchParams | undefined, signal: AbortSignal | undefined, post: boolean): Promise<unknown> {
      if (signal?.aborted) throw new SafeQueryError('Query cancelled');
      const timeout = AbortSignal.timeout(timeoutMs + 1_000);
      const url = root + path + (!post && params ? `?${params}` : '');
      let res: Response;
      try {
        res = await fetch(url, {
          method: post ? 'POST' : 'GET',
          headers: post ? { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' } : headers,
          body: post ? params : undefined,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          redirect: 'error',
        });
      } catch (err) {
        if (signal?.aborted) throw new SafeQueryError('Query cancelled');
        if (timeout.aborted) throw new SafeQueryError(`Query timed out after ${timeoutMs} ms`);
        throw new Error(`prometheus: ${(err as Error).message}`);
      }
      if (Number(res.headers.get('content-length') ?? 0) > MAX_RESPONSE_BYTES) {
        throw new SafeQueryError('Prometheus response is too large; aggregate or narrow the query');
      }
      const text = await res.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new SafeQueryError('Prometheus response is too large; aggregate or narrow the query');
      let body: PromResponse;
      try {
        body = JSON.parse(text) as PromResponse;
      } catch {
        throw new Error(`prometheus: HTTP ${res.status} with a non-JSON body`);
      }
      if (body.status !== 'success') {
        if (body.errorType === 'timeout') throw new SafeQueryError(`Query timed out after ${timeoutMs} ms`);
        if (body.errorType === 'canceled') throw new SafeQueryError('Query cancelled');
        // Parse and execution errors quote the query, so they are for editors only.
        throw new Error(`prometheus: ${body.errorType ?? `HTTP ${res.status}`}: ${body.error ?? 'request failed'}`);
      }
      return body.data;
    }

    return {
      async query(q, ctx) {
        const range = ctx.timeRange.to - ctx.timeRange.from;
        if ('labelValues' in q) {
          if (!LABEL_NAME.test(q.labelValues)) throw new SafeQueryError('labelValues must be a label name');
          // Variable options are asked over all time; look back no further than maxRange.
          const end = ctx.timeRange.to;
          const start = Math.max(ctx.timeRange.from, end - maxRangeMs);
          const params = new URLSearchParams({ start: String(start / 1000), end: String(end / 1000) });
          if (q.match) params.append('match[]', interpolatePromQL(q.match, ctx, { stepMs: minStepMs, minStepMs }));
          const data = (await call(`/api/v1/label/${q.labelValues}/values`, params, ctx.signal, false)) as string[];
          if (data.length > 10_000) throw new SafeQueryError('Label has more than 10,000 values');
          return [{ fields: [{ name: q.labelValues, type: 'string', values: data }] }];
        }

        if (range > maxRangeMs) throw new SafeQueryError(`Time range is longer than ${Math.round(maxRangeMs / 86_400_000)} days`);
        if (range <= 0) throw new SafeQueryError('Time range is empty');
        const stepMs = Math.ceil(Math.max(ctx.intervalMs, minStepMs, range / Math.min(MAX_POINTS, Math.max(1, ctx.maxDataPoints))) / 1000) * 1000;
        const expr = interpolatePromQL(q.expr, ctx, { stepMs, minStepMs });
        const params = new URLSearchParams({ query: expr, timeout: `${timeoutMs}ms` });

        if (q.instant) {
          params.set('time', String(ctx.timeRange.to / 1000));
          const data = (await call('/api/v1/query', params, ctx.signal, true)) as { resultType: string; result: unknown };
          return instantFrames(data, q.legendFormat, maxSeries);
        }
        // Aligning to the step lets nearby requests share Prometheus's own cache.
        const start = Math.floor(ctx.timeRange.from / stepMs) * stepMs;
        const end = Math.ceil(ctx.timeRange.to / stepMs) * stepMs;
        params.set('start', String(start / 1000));
        params.set('end', String(end / 1000));
        params.set('step', String(stepMs / 1000));
        const data = (await call('/api/v1/query_range', params, ctx.signal, true)) as { resultType: string; result: Array<{ metric: Labels; values: Sample[] }> };
        if (data.result.length > maxSeries) throw new SafeQueryError(`Query returned more than ${maxSeries} series; aggregate it, e.g. with sum by (...)`);
        // Steps without a sample become nulls, so charts break the line instead of drawing across the gap.
        return data.result.map((s) => seriesFrame(s.metric, fillSteps(s.values, start, end, stepMs), q.legendFormat));
      },

      async testConnection(): Promise<TestResult> {
        try {
          const info = (await call('/api/v1/status/buildinfo', undefined, undefined, false)) as { version?: string };
          return { ok: true, message: `Connected to Prometheus ${info.version ?? ''}`.trim() };
        } catch {
          // Thanos, Mimir and others may not serve buildinfo; a trivial query proves the API works.
          try {
            await call('/api/v1/query', new URLSearchParams({ query: 'vector(1)' }), undefined, true);
            return { ok: true, message: 'Connected to a Prometheus-compatible API' };
          } catch (err) {
            return { ok: false, message: err instanceof Error ? err.message : String(err) };
          }
        }
      },

      dispose: async () => {},
    };
  },
};

export default plugin;

/** "{{instance}} {{job}}" style legends; without one, metric{labels}, and never the query text. */
export function seriesName(labels: Labels, legendFormat?: string): string {
  if (legendFormat) return legendFormat.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, l: string) => labels[l] ?? '');
  const { __name__: metric = '', ...rest } = labels;
  const inner = Object.entries(rest).map(([k, v]) => `${k}="${v}"`).join(', ');
  return metric + (inner ? `{${inner}}` : '') || 'value';
}

/** Puts samples on the full step grid from start to end (ms), with null where Prometheus returned none. */
export function fillSteps(samples: Sample[], startMs: number, endMs: number, stepMs: number): Array<[number, string | null]> {
  const byTime = new Map(samples.map((s) => [Math.round(s[0] * 1000), s[1]]));
  const out: Array<[number, string | null]> = [];
  for (let t = startMs; t <= endMs; t += stepMs) out.push([t / 1000, byTime.get(t) ?? null]);
  return out;
}

function sampleValue(v: string | null): number | null {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function seriesFrame(labels: Labels, samples: Array<[number, string | null]>, legendFormat?: string): DataFrame {
  return {
    name: seriesName(labels, legendFormat),
    fields: [
      { name: 'time', type: 'time', values: samples.map((s) => Math.round(s[0] * 1000)) },
      { name: seriesName(labels, legendFormat), type: 'number', values: samples.map((s) => sampleValue(s[1])) },
    ],
  };
}

/** A vector becomes one table: series name first (bar and pie categories), then each label, then the value. */
function instantFrames(data: { resultType: string; result: unknown }, legendFormat: string | undefined, maxSeries: number): DataFrame[] {
  if (data.resultType === 'scalar' || data.resultType === 'string') {
    const [t, v] = data.result as Sample;
    return [{
      fields: [
        { name: 'time', type: 'time', values: [Math.round(t * 1000)] },
        data.resultType === 'scalar' ? { name: 'value', type: 'number', values: [sampleValue(v)] } : { name: 'value', type: 'string', values: [v] },
      ],
    }];
  }
  if (data.resultType === 'matrix') {
    const result = data.result as Array<{ metric: Labels; values: Sample[] }>;
    if (result.length > maxSeries) throw new SafeQueryError(`Query returned more than ${maxSeries} series; aggregate it, e.g. with sum by (...)`);
    return result.map((s) => seriesFrame(s.metric, s.values, legendFormat));
  }
  const result = data.result as Array<{ metric: Labels; value: Sample }>;
  if (result.length > maxSeries) throw new SafeQueryError(`Query returned more than ${maxSeries} series; aggregate it, e.g. with sum by (...)`);
  const labelNames = [...new Set(result.flatMap((r) => Object.keys(r.metric)))].filter((l) => l !== '__name__').sort();
  const fields: Field[] = [
    { name: 'series', type: 'string', values: result.map((r) => seriesName(r.metric, legendFormat)) },
    ...labelNames.map((l): Field => ({ name: l, type: 'string', values: result.map((r) => r.metric[l] ?? null) })),
    { name: 'value', type: 'number', values: result.map((r) => sampleValue(r.value[1])) },
  ];
  return [{ fields }];
}

import {
  calcInterval,
  migrateDashboard,
  resolveTimeRange,
  roundTimeRange,
  TimeRangeError,
  validateVariables,
  VariableError,
  type Dashboard,
  type DataFrame,
  type Panel,
  type VariableDef,
} from '@tesserajs/core';
import { SafeQueryError, type DatasourceInstance, type DatasourcePlugin, type QueryContext } from './plugin.js';

export type Permission = 'dashboard.view' | 'dashboard.edit' | 'query.adhoc' | 'datasource.manage';

export interface TesseraUser {
  id: string;
  roles: string[];
  groups?: string[];
  /** Exposed to queries as $__scope (e.g. tenant id). Never taken from the browser. */
  scope?: string | number;
}

export interface DashboardStore {
  list(): Promise<Dashboard[]>;
  get(uid: string): Promise<Dashboard | undefined>;
}

export interface ConfiguredDatasource {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugin: DatasourcePlugin<any, any>;
  config: unknown;
}

export interface TesseraConfig {
  /** Datasources by id; panels refer to these ids. */
  datasources: Record<string, ConfiguredDatasource>;
  store: DashboardStore;
  /** Returns the logged-in user, or null for 401. */
  currentUser(req: Request): Promise<TesseraUser | null> | TesseraUser | null;
  /** Role lists per permission; '*' = any logged-in user. Unset: view for all, the rest superadmin only. */
  permissions?: Partial<Record<Permission, string[]>>;
  /** Replaces the permission map. Must return false for anything it doesn't recognise. */
  authorize?(user: TesseraUser, permission: Permission): boolean;
  /** Path the handler is mounted at, e.g. '/api/tessera'. */
  basePath: string;
  /** Origins allowed to POST besides the request's own origin. */
  allowedOrigins?: string[];
  limits?: { queriesPerMinute?: number };
  /**
   * Results are cached per datasource, query, rounded time range, interval, variables and scope.
   * Identical queries running at the same time share one database call. ttlMs 0 keeps only the sharing.
   */
  cache?: { ttlMs?: number; maxEntries?: number };
  /** Called once per target query: the audit trail. Never receives query text or results. */
  onQuery?(event: QueryEvent): void;
  /** Called with errors not shown to the user. Default: console.error. */
  onError?(requestId: string, err: unknown): void;
}

export interface QueryEvent {
  requestId: string;
  userId: string;
  dashboardUid: string;
  panelId: number;
  refId: string;
  datasource: string;
  durationMs: number;
  cached: boolean;
  rows: number;
  error?: string;
}

const DEFAULT_PERMISSIONS: Record<Permission, string[]> = {
  'dashboard.view': ['*'],
  'dashboard.edit': ['superadmin'],
  'query.adhoc': ['superadmin'],
  'datasource.manage': ['superadmin'],
};
const MAX_DATA_POINTS_CAP = 5_000;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Framework-neutral handler on the Fetch API: Next.js route handlers use it as is; other frameworks adapt. */
export function createTessera(config: TesseraConfig) {
  const instances = new Map<string, DatasourceInstance<unknown>>();
  const windows = new Map<string, { start: number; count: number }>();
  const perMinute = config.limits?.queriesPerMinute ?? 120;
  const base = config.basePath.replace(/\/$/, '');
  const ttlMs = config.cache?.ttlMs ?? 30_000;
  const maxEntries = config.cache?.maxEntries ?? 500;
  const cache = new Map<string, { expires: number; frames: DataFrame[] }>();
  const flights = new Map<string, { promise: Promise<DataFrame[]>; controller: AbortController; waiters: number }>();

  const can = (user: TesseraUser, p: Permission) => {
    if (config.authorize) return config.authorize(user, p) === true;
    const roles = (config.permissions ? config.permissions[p] : DEFAULT_PERMISSIONS[p]) ?? [];
    return roles.some((r) => r === '*' || user.roles.includes(r));
  };

  const onAccessList = (user: TesseraUser, d: Dashboard) =>
    (d.access?.viewers ?? []).some((e) =>
      'role' in e ? user.roles.includes(e.role) : 'user' in e ? e.user === user.id : (user.groups ?? []).includes(e.group),
    );

  /** Editors see every dashboard; viewers need the permission and a place on the access list. */
  const mayView = (user: TesseraUser, d: Dashboard) =>
    can(user, 'dashboard.edit') || (can(user, 'dashboard.view') && onAccessList(user, d));

  function instance(id: string): DatasourceInstance<unknown> {
    let inst = instances.get(id);
    if (!inst) {
      const ds = config.datasources[id];
      if (!ds) throw new SafeQueryError('Panel datasource is not configured');
      inst = ds.plugin.create(ds.config) as DatasourceInstance<unknown>;
      instances.set(id, inst);
    }
    return inst;
  }

  /**
   * Runs a datasource query once per key: a fresh cached result is reused, and requests that arrive
   * while it runs wait for the same call. The call is cancelled only when every waiter has gone.
   */
  async function cachedQuery(
    dsId: string,
    target: unknown,
    ctx: QueryContext,
  ): Promise<{ frames: DataFrame[]; cached: boolean }> {
    const key = stableJson([dsId, target, ctx.timeRange, ctx.intervalMs, ctx.maxDataPoints, ctx.vars, ctx.scope ?? null]);
    const hit = cache.get(key);
    if (hit && hit.expires > Date.now()) return { frames: hit.frames, cached: true };
    if (hit) cache.delete(key);

    let flight = flights.get(key);
    if (!flight) {
      const controller = new AbortController();
      const promise = instance(dsId)
        .query(target, { ...ctx, signal: controller.signal })
        .then((frames) => {
          if (ttlMs > 0) {
            cache.set(key, { expires: Date.now() + ttlMs, frames });
            if (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
          }
          return frames;
        })
        .finally(() => {
          if (flights.get(key) === created) flights.delete(key);
        });
      promise.catch(() => {}); // a flight every waiter left must not raise an unhandled rejection
      const created = { promise, controller, waiters: 0 };
      flight = created;
      flights.set(key, flight);
    }
    const f = flight;
    f.waiters++;
    const frames = await new Promise<DataFrame[]>((resolve, reject) => {
      const leave = () => {
        if (--f.waiters === 0) {
          if (flights.get(key) === f) flights.delete(key);
          f.controller.abort();
        }
        reject(new SafeQueryError('Query cancelled'));
      };
      if (ctx.signal.aborted) return leave();
      ctx.signal.addEventListener('abort', leave, { once: true });
      f.promise.then(
        (v) => { ctx.signal.removeEventListener('abort', leave); f.waiters--; resolve(v); },
        (e) => { ctx.signal.removeEventListener('abort', leave); f.waiters--; reject(e); },
      );
    });
    return { frames, cached: false };
  }

  function rateLimit(user: TesseraUser) {
    const now = Date.now();
    const w = windows.get(user.id);
    if (!w || now - w.start >= 60_000) windows.set(user.id, { start: now, count: 1 });
    else if (++w.count > perMinute) throw new HttpError(429, 'Too many queries; try again in a minute');
  }

  async function loadDashboard(uid: string, user: TesseraUser): Promise<Dashboard> {
    const raw = await config.store.get(uid);
    if (!raw) throw new HttpError(404, 'Dashboard not found');
    const d = migrateDashboard(raw);
    if (!mayView(user, d)) throw new HttpError(403, 'You do not have access to this dashboard');
    return d;
  }

  /** Options of `query` variables, computed here so the browser can never supply them. */
  async function queryOptions(defs: VariableDef[], signal: AbortSignal): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const def of defs) {
      if (def.type !== 'query') continue;
      const { frames } = await cachedQuery(def.datasource, def.query, {
        timeRange: roundTimeRange({ from: 0, to: Date.now() }, 60_000),
        intervalMs: 60_000,
        maxDataPoints: 1_000,
        vars: {},
        signal,
      });
      out[def.name] = (frames[0]?.fields[0]?.values ?? []).filter((v) => v !== null).map(String);
    }
    return out;
  }

  /** What a viewer may see: no query text, no datasource ids. */
  function forViewer(d: Dashboard): Dashboard {
    return {
      ...d,
      panels: d.panels.map(({ datasource: _ds, targets, ...p }) => ({ ...p, targets: targets.map((t) => ({ refId: t.refId })) })),
      variables: d.variables.map((v) => (v.type === 'query' ? { name: v.name, label: v.label, type: 'query', datasource: '', query: {}, multi: v.multi } : v)) as VariableDef[],
      access: undefined,
    };
  }

  async function route(req: Request, user: TesseraUser, path: string, requestId: string): Promise<Response> {
    if (req.method === 'GET' && path === '/dashboards') {
      const all = await config.store.list();
      const visible = all.map((d) => migrateDashboard(d)).filter((d) => mayView(user, d));
      return json({ dashboards: visible.map((d) => ({ uid: d.uid, title: d.title })) });
    }

    const one = /^\/dashboards\/([A-Za-z0-9_-]+)$/.exec(path);
    if (req.method === 'GET' && one) {
      const d = await loadDashboard(one[1]!, user);
      const editor = can(user, 'dashboard.edit');
      return json({
        dashboard: editor ? d : forViewer(d),
        variableOptions: await queryOptions(d.variables, req.signal),
        canEdit: editor,
      });
    }

    if (req.method === 'POST' && path === '/query') {
      rateLimit(user);
      const body = (await req.json().catch(() => null)) as {
        dashboardUid?: unknown; panelId?: unknown; timeRange?: { from?: unknown; to?: unknown }; vars?: unknown; maxDataPoints?: unknown;
      } | null;
      if (!body || typeof body.dashboardUid !== 'string' || typeof body.panelId !== 'number') {
        throw new HttpError(400, 'Expected { dashboardUid, panelId, timeRange, vars }');
      }
      const d = await loadDashboard(body.dashboardUid, user);
      const panel: Panel | undefined = d.panels.find((p) => p.id === body.panelId);
      if (!panel) throw new HttpError(404, 'Panel not found');
      if (!panel.datasource) throw new HttpError(400, 'Panel has no datasource');

      const rawRange = {
        from: typeof body.timeRange?.from === 'string' ? body.timeRange.from : d.time.from,
        to: typeof body.timeRange?.to === 'string' ? body.timeRange.to : d.time.to,
      };
      const resolved = resolveTimeRange(rawRange, Date.now());
      const inputVars = body.vars && typeof body.vars === 'object' ? (body.vars as Record<string, unknown>) : {};
      const vars = validateVariables(d.variables, inputVars, { queryOptions: await queryOptions(d.variables, req.signal) });
      const maxDataPoints = Math.min(
        MAX_DATA_POINTS_CAP,
        typeof body.maxDataPoints === 'number' && body.maxDataPoints > 0 ? Math.floor(body.maxDataPoints) : 1_000,
      );
      const intervalMs = calcInterval(resolved, maxDataPoints);
      // Rounding to the interval lets "now-7d" requests a few seconds apart share a cache entry.
      const ctx: QueryContext = {
        timeRange: roundTimeRange(resolved, intervalMs),
        intervalMs,
        maxDataPoints,
        vars,
        scope: user.scope,
        signal: req.signal,
      };
      const dsId = panel.datasource;
      const results: Array<{ refId: string; frames?: DataFrame[]; error?: string }> = [];
      for (const target of panel.targets) {
        const started = Date.now();
        const event: QueryEvent = {
          requestId, userId: user.id, dashboardUid: d.uid, panelId: panel.id, refId: target.refId,
          datasource: dsId, durationMs: 0, cached: false, rows: 0,
        };
        try {
          const { frames, cached } = await cachedQuery(dsId, target, ctx);
          results.push({ refId: target.refId, frames });
          event.cached = cached;
          event.rows = frames.reduce((n, f) => n + (f.fields[0]?.values.length ?? 0), 0);
        } catch (err) {
          const message = errorMessage(err, can(user, 'dashboard.edit'), requestId);
          results.push({ refId: target.refId, error: message });
          event.error = message;
        }
        event.durationMs = Date.now() - started;
        config.onQuery?.(event);
      }
      return json({ results, intervalMs });
    }

    throw new HttpError(404, 'Not found');
  }

  function errorMessage(err: unknown, editor: boolean, requestId: string): string {
    if (err instanceof SafeQueryError || err instanceof VariableError || err instanceof TimeRangeError) return err.message;
    (config.onError ?? ((id, e) => console.error(`[tessera ${id}]`, e)))(requestId, err);
    // Driver errors may echo SQL or schema names: editors see them, viewers get a reference.
    return editor && err instanceof Error ? err.message : `Query failed (ref ${requestId})`;
  }

  async function handle(req: Request): Promise<Response> {
    const requestId = crypto.randomUUID().slice(0, 8);
    try {
      const url = new URL(req.url);
      if (!url.pathname.startsWith(base)) throw new HttpError(404, 'Not found');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        const origin = req.headers.get('origin');
        if (origin && origin !== url.origin && !(config.allowedOrigins ?? []).includes(origin)) {
          throw new HttpError(403, 'Cross-origin request refused');
        }
      }
      const user = await config.currentUser(req);
      if (!user) throw new HttpError(401, 'Not logged in');
      return await route(req, user, url.pathname.slice(base.length) || '/', requestId);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      if (err instanceof VariableError || err instanceof TimeRangeError) return json({ error: err.message }, 400);
      if (err instanceof SafeQueryError) return json({ error: err.message }, 400);
      (config.onError ?? ((id, e) => console.error(`[tessera ${id}]`, e)))(requestId, err);
      return json({ error: `Server error (ref ${requestId})` }, 500);
    }
  }

  async function dispose() {
    await Promise.all([...instances.values()].map((i) => i.dispose()));
    instances.clear();
    cache.clear();
  }

  return { handle, dispose };
}

/** Dashboards kept in memory, e.g. loaded from JSON files. The Postgres store comes later. */
export function memoryStore(dashboards: Dashboard[]): DashboardStore {
  return {
    list: async () => dashboards,
    get: async (uid) => dashboards.find((d) => d.uid === uid),
  };
}

/** JSON with sorted object keys, so equal values give equal cache keys. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : val,
  );
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

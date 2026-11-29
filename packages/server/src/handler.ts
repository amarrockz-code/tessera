import {
  calcInterval,
  migrateDashboard,
  resolveTimeRange,
  roundTimeRange,
  TimeRangeError,
  DashboardSchemaError,
  SCHEMA_VERSION,
  validateDashboard,
  validateVariables,
  VariableError,
  type Dashboard,
  type DataFrame,
  type Panel,
  type Target,
  type TimeRange,
  type VariableDef,
} from '@tesserajs/core';
import { SafeQueryError, type DatasourceInstance, type DatasourcePlugin, type QueryContext } from './plugin.js';
import { VersionConflictError, type DashboardStore, type DashboardVersionInfo, type DatasourceStore, type WritableDashboardStore } from './store.js';

export type Permission = 'dashboard.view' | 'dashboard.edit' | 'query.adhoc' | 'datasource.manage';

export interface TesseraUser {
  id: string;
  roles: string[];
  groups?: string[];
  /** Exposed to queries as $__scope (e.g. tenant id). Never taken from the browser. */
  scope?: string | number;
}

export interface ConfiguredDatasource {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugin: DatasourcePlugin<any, any>;
  config: unknown;
}

export interface TesseraConfig {
  /** Datasources fixed in code, by id; panels refer to these ids. They can't be edited through the API. */
  datasources?: Record<string, ConfiguredDatasource>;
  /** Dashboards. A WritableDashboardStore (e.g. @tesserajs/store-postgres) enables saving through the API. */
  store: DashboardStore;
  /** Datasources managed through the API, secrets encrypted. Needs `plugins`. */
  datasourceStore?: DatasourceStore;
  /** Plugins that stored datasources may use; also listed to editors for their query forms. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  plugins?: Array<DatasourcePlugin<any, any>>;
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
  /** Empty for ad-hoc queries. */
  dashboardUid: string;
  /** 0 for ad-hoc queries. */
  panelId: number;
  /** An editor's unsaved query (POST /query/adhoc). */
  adhoc?: boolean;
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
const MAX_ADHOC_TARGETS = 10;

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Framework-neutral handler on the Fetch API: Next.js route handlers use it as is; other frameworks adapt. */
export function createTessera(config: TesseraConfig) {
  const instances = new Map<string, Promise<DatasourceInstance<unknown>>>();
  const fixed = config.datasources ?? {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plugins = new Map<string, DatasourcePlugin<any, any>>();
  for (const p of [...(config.plugins ?? []), ...Object.values(fixed).map((d) => d.plugin)]) {
    if (!plugins.has(p.type)) plugins.set(p.type, p);
  }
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

  /** One live instance per datasource id, created on first use; concurrent first uses share it. */
  function instance(id: string): Promise<DatasourceInstance<unknown>> {
    let inst = instances.get(id);
    if (!inst) {
      const created = (async () => {
        const ds = fixed[id];
        if (ds) return ds.plugin.create(ds.config) as DatasourceInstance<unknown>;
        const stored = await config.datasourceStore?.getDatasource(id);
        if (!stored) throw new SafeQueryError('Panel datasource is not configured');
        const plugin = plugins.get(stored.type);
        if (!plugin) throw new SafeQueryError(`No plugin installed for datasource type "${stored.type}"`);
        return plugin.create({ ...stored.config, ...stored.secrets }) as DatasourceInstance<unknown>;
      })();
      created.catch(() => {
        if (instances.get(id) === created) instances.delete(id);
      });
      inst = created;
      instances.set(id, inst);
    }
    return inst;
  }

  /** After a datasource is edited or deleted: drop its connection and cached results. */
  async function forget(id: string) {
    const inst = instances.get(id);
    instances.delete(id);
    const prefix = JSON.stringify([id]).slice(0, -1) + ',';
    for (const key of cache.keys()) if (key.startsWith(prefix)) cache.delete(key);
    await inst?.then((i) => i.dispose(), () => {});
  }

  async function datasourceIds(): Promise<Set<string>> {
    const stored = (await config.datasourceStore?.listDatasources()) ?? [];
    return new Set([...Object.keys(fixed), ...stored.map((d) => d.id)]);
  }

  /** Datasource ids a dashboard's panels and query variables use. */
  const usedDatasources = (d: Dashboard) =>
    new Set([...d.panels.flatMap((p) => (p.datasource ? [p.datasource] : [])), ...d.variables.flatMap((v) => (v.type === 'query' ? [v.datasource] : []))]);

  function need(user: TesseraUser, ...perms: Permission[]) {
    if (!perms.some((p) => can(user, p))) throw new HttpError(403, 'You do not have permission to do this');
  }

  function writable(): WritableDashboardStore {
    const s = config.store as Partial<WritableDashboardStore>;
    if (typeof s.save !== 'function') throw new HttpError(405, 'Dashboards are read-only here: the store cannot save');
    return config.store as WritableDashboardStore;
  }

  function dsStore(): DatasourceStore {
    if (!config.datasourceStore) throw new HttpError(405, 'Datasources are fixed in server config here');
    return config.datasourceStore;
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
        .then((i) => i.query(target, { ...ctx, signal: controller.signal }))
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

  /**
   * Options of `query` variables, computed here so the browser can never supply them. With `errors`,
   * a failing variable gets no options and its error is collected instead of failing the whole call.
   */
  async function queryOptions(defs: VariableDef[], signal: AbortSignal, errors?: Record<string, unknown>): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    for (const def of defs) {
      if (def.type !== 'query') continue;
      if (errors) {
        try {
          out[def.name] = await optionsOf(def, signal);
        } catch (err) {
          if (signal.aborted) throw err;
          out[def.name] = [];
          errors[def.name] = err;
        }
      } else out[def.name] = await optionsOf(def, signal);
    }
    return out;
  }

  async function optionsOf(def: Extract<VariableDef, { type: 'query' }>, signal: AbortSignal): Promise<string[]> {
    const { frames } = await cachedQuery(def.datasource, def.query, {
      timeRange: roundTimeRange({ from: 0, to: Date.now() }, 60_000),
      intervalMs: 60_000,
      maxDataPoints: 1_000,
      vars: {},
      signal,
    });
    return (frames[0]?.fields[0]?.values ?? []).filter((v) => v !== null).map(String);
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
      return json({
        dashboards: visible.map((d) => ({ uid: d.uid, title: d.title })),
        // Hosts show a "New dashboard" button on this (PUT with expectedVersion 0 creates one).
        canCreate: can(user, 'dashboard.edit') && typeof (config.store as Partial<WritableDashboardStore>).save === 'function',
      });
    }

    const one = /^\/dashboards\/([A-Za-z0-9_-]+)$/.exec(path);
    if (req.method === 'GET' && one) {
      const d = await loadDashboard(one[1]!, user);
      const editor = can(user, 'dashboard.edit');
      // A broken variable query must not lock editors out of the dashboard that has it.
      const failed: Record<string, unknown> = {};
      const variableOptions = await queryOptions(d.variables, req.signal, failed);
      const variableErrors = Object.fromEntries(Object.entries(failed).map(([name, err]) => [name, errorMessage(err, editor, requestId)]));
      return json({
        dashboard: editor ? d : forViewer(d),
        variableOptions,
        ...(Object.keys(variableErrors).length ? { variableErrors } : {}),
        canEdit: editor,
        // The editor UI: saving needs a writable store, previewing unsaved queries needs query.adhoc.
        canSave: editor && typeof (config.store as Partial<WritableDashboardStore>).save === 'function',
        canPreview: can(user, 'query.adhoc'),
      });
    }

    if (req.method === 'POST' && path === '/query') {
      rateLimit(user);
      const body = await readJson(req);
      if (typeof body.dashboardUid !== 'string' || typeof body.panelId !== 'number') {
        throw new HttpError(400, 'Expected { dashboardUid, panelId, timeRange, vars }');
      }
      const d = await loadDashboard(body.dashboardUid, user);
      const panel: Panel | undefined = d.panels.find((p) => p.id === body.panelId);
      if (!panel) throw new HttpError(404, 'Panel not found');
      if (!panel.datasource) throw new HttpError(400, 'Panel has no datasource');
      const ctx = await queryContext(body, d.time, d.variables, user, req.signal);
      const results = await runTargets(panel.datasource, panel.targets, ctx, user, requestId, { dashboardUid: d.uid, panelId: panel.id }, true);
      return json({ results, intervalMs: ctx.intervalMs });
    }

    // An editor's unsaved panel: the browser sends the query itself, so only query.adhoc may use it.
    // Values still go through validateVariables, scope still comes from the user, and the datasource's
    // read-only controls still apply. Results are never cached.
    if (req.method === 'POST' && path === '/query/adhoc') {
      need(user, 'query.adhoc');
      rateLimit(user);
      const body = await readJson(req);
      if (typeof body.datasource !== 'string' || !Array.isArray(body.targets) || body.targets.length === 0) {
        throw new HttpError(400, 'Expected { datasource, targets, timeRange, variables, vars }');
      }
      if (body.targets.length > MAX_ADHOC_TARGETS) throw new HttpError(400, `At most ${MAX_ADHOC_TARGETS} targets`);
      if (!(await datasourceIds()).has(body.datasource)) throw new HttpError(400, 'Unknown datasource');
      const time = { from: 'now-6h', to: 'now' };
      // Check the targets and variable definitions with the same rules as a saved dashboard.
      const d = validateDashboard({
        uid: 'adhoc', title: 'adhoc', schemaVersion: SCHEMA_VERSION, time,
        variables: body.variables ?? [],
        panels: [{ id: 1, type: 'adhoc', title: '', gridPos: { x: 0, y: 0, w: 24, h: 1 }, datasource: body.datasource, targets: body.targets }],
      });
      await checkDatasources(d);
      const ctx = await queryContext(body, time, d.variables, user, req.signal);
      const results = await runTargets(body.datasource, d.panels[0]!.targets, ctx, user, requestId, { dashboardUid: '', panelId: 0, adhoc: true }, false);
      return json({ results, intervalMs: ctx.intervalMs });
    }

    const versions = /^\/dashboards\/([A-Za-z0-9_-]+)\/versions(?:\/(\d+))?$/.exec(path);
    if (req.method === 'GET' && versions) {
      need(user, 'dashboard.edit');
      const store = writable();
      if (versions[2] === undefined) return json({ versions: await store.versions(versions[1]!) });
      const d = await store.getVersion(versions[1]!, Number(versions[2]));
      if (!d) throw new HttpError(404, 'Version not found');
      return json({ dashboard: migrateDashboard(d) });
    }

    if (req.method === 'PUT' && one) {
      need(user, 'dashboard.edit');
      const store = writable();
      const body = await readJson(req);
      const { expectedVersion, message } = body;
      if (typeof expectedVersion !== 'number') throw new HttpError(400, 'Expected { dashboard, expectedVersion }; 0 creates');
      if (message !== undefined && (typeof message !== 'string' || message.length > 500)) throw new HttpError(400, 'message must be text up to 500 characters');
      const d = validateDashboard(body.dashboard);
      if (d.uid !== one[1]) throw new HttpError(400, 'Dashboard uid does not match the URL');
      await checkDatasources(d);
      try {
        const saved = await store.save(d, { expectedVersion, userId: user.id, message: message as string | undefined });
        return json({ dashboard: saved }, expectedVersion === 0 ? 201 : 200);
      } catch (err) {
        if (err instanceof VersionConflictError) return json({ error: err.message, currentVersion: err.currentVersion }, 409);
        throw err;
      }
    }

    if (req.method === 'DELETE' && one) {
      need(user, 'dashboard.edit');
      if (!(await writable().delete(one[1]!))) throw new HttpError(404, 'Dashboard not found');
      return json({ deleted: true });
    }

    if (req.method === 'GET' && path === '/datasources') {
      need(user, 'dashboard.edit', 'query.adhoc', 'datasource.manage');
      const manage = can(user, 'datasource.manage');
      const stored = (await config.datasourceStore?.listDatasources()) ?? [];
      const fromConfig = Object.entries(fixed).map(([id, ds]) => ({ id, type: ds.plugin.type, name: id, source: 'config' as const }));
      const fromStore = stored
        .filter((ds) => !(ds.id in fixed))
        .map((ds) => (manage ? { ...ds, source: 'store' as const } : { id: ds.id, type: ds.type, name: ds.name, source: 'store' as const }));
      return json({
        datasources: [...fromConfig, ...fromStore],
        plugins: [...plugins.values()].map((p) => ({ type: p.type, configSchema: p.configSchema, querySchema: p.querySchema, secretFields: p.secretFields })),
        canManage: manage && !!config.datasourceStore,
      });
    }

    if (req.method === 'POST' && path === '/datasources/test') {
      need(user, 'datasource.manage');
      const body = await readJson(req);
      // { id } alone tests the datasource as configured; with { type, config } it tests unsaved settings.
      if (body.type === undefined) {
        if (typeof body.id !== 'string' || !(await datasourceIds()).has(body.id)) throw new HttpError(404, 'Datasource not found');
        return json(await testInstance(() => instance(body.id as string), false));
      }
      const { plugin, config: cfg, secrets } = checkDatasourceInput(body);
      const stored = typeof body.id === 'string' ? await config.datasourceStore?.getDatasource(body.id) : undefined;
      const kept = stored?.type === plugin.type ? stored.secrets : {};
      const merged = { ...kept, ...Object.fromEntries(Object.entries(secrets).filter(([, v]) => v !== null)) };
      for (const [f, v] of Object.entries(secrets)) if (v === null) delete (merged as Record<string, unknown>)[f];
      return json(await testInstance(async () => plugin.create({ ...cfg, ...merged }) as DatasourceInstance<unknown>, true));
    }

    // Tables and columns for the editor's SQL autocomplete. Anyone who may run ad-hoc queries could read them anyway.
    const schemaOf = /^\/datasources\/([A-Za-z0-9_-]{1,64})\/schema$/.exec(path);
    if (req.method === 'GET' && schemaOf) {
      need(user, 'query.adhoc');
      if (!(await datasourceIds()).has(schemaOf[1]!)) throw new HttpError(404, 'Datasource not found');
      const inst = await instance(schemaOf[1]!);
      if (!inst.schema) return json({ tables: [], supported: false });
      try {
        return json({ ...(await inst.schema(req.signal)), supported: true });
      } catch (err) {
        return json({ error: errorMessage(err, true, requestId) }, 502);
      }
    }

    const ds = /^\/datasources\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (req.method === 'PUT' && ds) {
      need(user, 'datasource.manage');
      const store = dsStore();
      const id = ds[1]!;
      if (id in fixed) throw new HttpError(400, 'This datasource is set in server config and cannot be edited here');
      const body = await readJson(req);
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.length > 200) throw new HttpError(400, 'name must be 1-200 characters');
      const { plugin, config: cfg, secrets } = checkDatasourceInput(body);
      // Secrets the new type doesn't have (after a type change) are dropped.
      const before = await store.getDatasource(id);
      for (const f of Object.keys(before?.secrets ?? {})) if (!plugin.secretFields.includes(f) && !(f in secrets)) secrets[f] = null;
      const saved = await store.saveDatasource({ id, type: plugin.type, name: body.name, config: cfg, secrets });
      await forget(id);
      return json({ datasource: saved }, before ? 200 : 201);
    }

    if (req.method === 'DELETE' && ds) {
      need(user, 'datasource.manage');
      const store = dsStore();
      const id = ds[1]!;
      if (id in fixed) throw new HttpError(400, 'This datasource is set in server config and cannot be deleted here');
      const using = (await config.store.list()).map((d) => migrateDashboard(d)).filter((d) => usedDatasources(d).has(id));
      if (using.length) return json({ error: 'Datasource is used by dashboards', dashboards: using.map((d) => d.uid) }, 409);
      if (!(await store.deleteDatasource(id))) throw new HttpError(404, 'Datasource not found');
      await forget(id);
      return json({ deleted: true });
    }

    throw new HttpError(404, 'Not found');
  }

  function errorMessage(err: unknown, editor: boolean, requestId: string): string {
    if (err instanceof SafeQueryError || err instanceof VariableError || err instanceof TimeRangeError) return err.message;
    (config.onError ?? ((id, e) => console.error(`[tessera ${id}]`, e)))(requestId, err);
    // Driver errors may echo SQL or schema names: editors see them, viewers get a reference.
    return editor && err instanceof Error ? err.message : `Query failed (ref ${requestId})`;
  }

  /** Time range, interval and validated variables for one query request. */
  async function queryContext(
    body: Record<string, unknown>,
    defaultTime: { from: string; to: string },
    defs: VariableDef[],
    user: TesseraUser,
    signal: AbortSignal,
  ): Promise<QueryContext> {
    const range = (body.timeRange ?? {}) as { from?: unknown; to?: unknown };
    const resolved: TimeRange = resolveTimeRange(
      { from: typeof range.from === 'string' ? range.from : defaultTime.from, to: typeof range.to === 'string' ? range.to : defaultTime.to },
      Date.now(),
    );
    const inputVars = body.vars && typeof body.vars === 'object' ? (body.vars as Record<string, unknown>) : {};
    const vars = validateVariables(defs, inputVars, { queryOptions: await queryOptions(defs, signal) });
    const maxDataPoints = Math.min(
      MAX_DATA_POINTS_CAP,
      typeof body.maxDataPoints === 'number' && body.maxDataPoints > 0 ? Math.floor(body.maxDataPoints) : 1_000,
    );
    const intervalMs = calcInterval(resolved, maxDataPoints);
    // Rounding to the interval lets "now-7d" requests a few seconds apart share a cache entry.
    return { timeRange: roundTimeRange(resolved, intervalMs), intervalMs, maxDataPoints, vars, scope: user.scope, signal };
  }

  async function runTargets(
    dsId: string,
    targets: Target[],
    ctx: QueryContext,
    user: TesseraUser,
    requestId: string,
    where: Pick<QueryEvent, 'dashboardUid' | 'panelId' | 'adhoc'>,
    useCache: boolean,
  ) {
    const results: Array<{ refId: string; frames?: DataFrame[]; error?: string }> = [];
    for (const target of targets) {
      const started = Date.now();
      const event: QueryEvent = { requestId, userId: user.id, ...where, refId: target.refId, datasource: dsId, durationMs: 0, cached: false, rows: 0 };
      try {
        const { frames, cached } = useCache
          ? await cachedQuery(dsId, target, ctx)
          : { frames: await (await instance(dsId)).query(target, ctx), cached: false };
        results.push({ refId: target.refId, frames });
        event.cached = cached;
        event.rows = frames.reduce((n, f) => n + (f.fields[0]?.values.length ?? 0), 0);
      } catch (err) {
        // Ad-hoc users wrote the query, so they see driver errors like editors do.
        const message = errorMessage(err, where.adhoc === true || can(user, 'dashboard.edit'), requestId);
        results.push({ refId: target.refId, error: message });
        event.error = message;
      }
      event.durationMs = Date.now() - started;
      config.onQuery?.(event);
    }
    return results;
  }

  /** Every datasource a dashboard names must exist, so a typo fails at save time rather than for viewers. */
  async function checkDatasources(d: Dashboard) {
    const known = await datasourceIds();
    for (const id of usedDatasources(d)) {
      if (!known.has(id)) throw new HttpError(400, `Unknown datasource "${id}"`);
    }
  }

  /** Splits a datasource body into plugin config and secrets by the plugin's secretFields. */
  function checkDatasourceInput(body: Record<string, unknown>) {
    const plugin = typeof body.type === 'string' ? plugins.get(body.type) : undefined;
    if (!plugin) throw new HttpError(400, `Unknown datasource type; installed: ${[...plugins.keys()].join(', ') || 'none'}`);
    const cfg = body.config;
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new HttpError(400, 'config must be an object');
    for (const f of plugin.secretFields) {
      if (f in cfg) throw new HttpError(400, `Send "${f}" in secrets, not config`);
    }
    const secrets: Record<string, string | null> = {};
    if (body.secrets !== undefined) {
      if (!body.secrets || typeof body.secrets !== 'object' || Array.isArray(body.secrets)) throw new HttpError(400, 'secrets must be an object');
      for (const [f, v] of Object.entries(body.secrets)) {
        if (!plugin.secretFields.includes(f)) throw new HttpError(400, `"${f}" is not a secret field of ${plugin.type}`);
        if (v !== null && typeof v !== 'string') throw new HttpError(400, `Secret "${f}" must be text or null`);
        secrets[f] = v as string | null;
      }
    }
    return { plugin, config: cfg as Record<string, unknown>, secrets };
  }

  /** Errors here go to datasource admins, who set the connection details, so they see the message. */
  async function testInstance(make: () => Promise<DatasourceInstance<unknown>>, throwaway: boolean) {
    let inst: DatasourceInstance<unknown> | undefined;
    try {
      inst = await make();
      return await inst.testConnection();
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : 'Connection failed' };
    } finally {
      if (throwaway) await inst?.dispose().catch(() => {});
    }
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
      if (err instanceof VariableError || err instanceof TimeRangeError || err instanceof DashboardSchemaError) return json({ error: err.message }, 400);
      if (err instanceof SafeQueryError) return json({ error: err.message }, 400);
      (config.onError ?? ((id, e) => console.error(`[tessera ${id}]`, e)))(requestId, err);
      return json({ error: `Server error (ref ${requestId})` }, 500);
    }
  }

  async function dispose() {
    await Promise.all([...instances.values()].map((p) => p.then((i) => i.dispose(), () => {})));
    instances.clear();
    cache.clear();
  }

  return { handle, dispose };
}

/**
 * Dashboards kept in memory, e.g. loaded from JSON files. Read-only unless `writable` is set; then
 * saves and their history live only until the process exits (demos, tests). For real saving, see
 * @tesserajs/store-postgres.
 */
export function memoryStore(dashboards: Dashboard[]): DashboardStore;
export function memoryStore(dashboards: Dashboard[], opts: { writable: true }): WritableDashboardStore;
export function memoryStore(dashboards: Dashboard[], opts?: { writable?: boolean }): DashboardStore {
  if (!opts?.writable) {
    return {
      list: async () => dashboards,
      get: async (uid) => dashboards.find((d) => d.uid === uid),
    };
  }
  const current = new Map<string, Dashboard>();
  const history = new Map<string, Array<{ d: Dashboard; info: DashboardVersionInfo }>>();
  const record = (d: Dashboard, userId?: string, message?: string) => {
    const list = history.get(d.uid) ?? [];
    list.unshift({ d, info: { version: d.version!, createdAt: new Date().toISOString(), createdBy: userId ?? null, message: message ?? null } });
    history.set(d.uid, list);
  };
  for (const d of dashboards) {
    const v1 = { ...d, version: 1 };
    current.set(d.uid, v1);
    record(v1);
  }
  const store: WritableDashboardStore = {
    list: async () => [...current.values()],
    get: async (uid) => current.get(uid),
    async save(d, { expectedVersion, userId, message }) {
      const now = current.get(d.uid)?.version ?? 0;
      if (now !== expectedVersion) throw new VersionConflictError(current.has(d.uid) ? now : null);
      const saved = { ...validateDashboard(d), version: now + 1 };
      current.set(d.uid, saved);
      record(saved, userId, message);
      return saved;
    },
    async delete(uid) {
      history.delete(uid);
      return current.delete(uid);
    },
    versions: async (uid) => (history.get(uid) ?? []).map((v) => v.info),
    getVersion: async (uid, n) => history.get(uid)?.find((v) => v.info.version === n)?.d,
  };
  return store;
}

/** JSON with sorted object keys, so equal values give equal cache keys. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)))
      : val,
  );
}

async function readJson(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object');
  return body as Record<string, unknown>;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

import type { VariableDef } from './variables.js';

/** Current dashboard JSON schema version. Bump it and add a migration when the shape changes. */
export const SCHEMA_VERSION = 1;

export interface Dashboard {
  uid: string;
  title: string;
  schemaVersion: number;
  /** Save counter, set by the server. */
  version?: number;
  /** Default time range, e.g. { from: 'now-6h', to: 'now' }. */
  time: { from: string; to: string };
  refresh?: string;
  variables: VariableDef[];
  panels: Panel[];
  access?: { viewers: AccessEntry[] };
}

export type AccessEntry = { role: string } | { user: string } | { group: string };

/** Position on a 24-column grid. */
export interface GridPos {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Panel {
  id: number;
  type: string;
  title: string;
  gridPos: GridPos;
  /** Id of a datasource stored on the server, never connection details. */
  datasource?: string;
  targets: Target[];
  options?: Record<string, unknown>;
}

/** One query in a panel. Its other fields are defined by the datasource plugin. */
export interface Target {
  refId: string;
  [key: string]: unknown;
}

type Migration = (dashboard: Record<string, unknown>) => Record<string, unknown>;

/** Keyed by the version a migration upgrades FROM. Empty until schema version 2. */
const migrations: Record<number, Migration> = {};

export class DashboardSchemaError extends Error {
  override name = 'DashboardSchemaError';
}

/** Upgrades saved dashboard JSON to the current schema version. */
export function migrateDashboard(input: unknown): Dashboard {
  if (typeof input !== 'object' || input === null) throw new DashboardSchemaError('Dashboard must be an object');
  let d = { ...(input as Record<string, unknown>) };
  const from = d.schemaVersion;
  if (typeof from !== 'number' || !Number.isInteger(from) || from < 1) {
    throw new DashboardSchemaError('Dashboard has no valid schemaVersion');
  }
  if (from > SCHEMA_VERSION) {
    throw new DashboardSchemaError(`Dashboard schemaVersion ${from} is newer than this Tessera (${SCHEMA_VERSION})`);
  }
  for (let v = from; v < SCHEMA_VERSION; v++) {
    const step = migrations[v];
    if (!step) throw new DashboardSchemaError(`No migration from schemaVersion ${v}`);
    d = { ...step(d), schemaVersion: v + 1 };
  }
  return d as unknown as Dashboard;
}

const UID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const VARIABLE_TYPES = ['custom', 'query', 'textbox', 'identifier'];
const MAX_PANELS = 200;

/**
 * Checks the structure of a dashboard an editor wants to save and returns it at the current schema
 * version. Throws DashboardSchemaError naming the first problem. Datasource ids are checked by the server.
 */
export function validateDashboard(input: unknown): Dashboard {
  const d = migrateDashboard(input);
  const fail = (msg: string): never => { throw new DashboardSchemaError(msg); };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isInt = (v: unknown, min: number) => typeof v === 'number' && Number.isInteger(v) && v >= min;

  if (typeof d.uid !== 'string' || !UID_RE.test(d.uid)) fail('uid must be 1-64 letters, digits, _ or -');
  if (typeof d.title !== 'string' || !d.title.trim() || d.title.length > 200) fail('title must be 1-200 characters');
  if (!isObj(d.time) || typeof d.time.from !== 'string' || typeof d.time.to !== 'string') fail('time needs from and to');
  if (d.refresh !== undefined && typeof d.refresh !== 'string') fail('refresh must be a string');

  if (!Array.isArray(d.variables)) fail('variables must be a list');
  const names = new Set<string>();
  d.variables.forEach((v, i) => {
    if (!isObj(v) || typeof v.name !== 'string' || !VAR_NAME_RE.test(v.name) || v.name.startsWith('__')) fail(`variable ${i + 1} needs a valid name`);
    if (names.has(v.name)) fail(`variable "${v.name}" appears twice`);
    names.add(v.name);
    if (!VARIABLE_TYPES.includes(v.type)) fail(`variable "${v.name}" has an unknown type`);
    const strings = (a: unknown) => Array.isArray(a) && a.every((x) => typeof x === 'string');
    if (v.type === 'custom' && !strings(v.options)) fail(`variable "${v.name}" needs a list of options`);
    if (v.type === 'identifier' && !(strings(v.allowed) && v.allowed.length > 0)) fail(`variable "${v.name}" needs allowed values`);
    if (v.type === 'query' && (typeof v.datasource !== 'string' || !isObj(v.query))) fail(`variable "${v.name}" needs a datasource and query`);
    if (v.type === 'textbox') {
      if (v.valueType !== 'string' && v.valueType !== 'number') fail(`variable "${v.name}" needs valueType string or number`);
      if (v.pattern !== undefined) {
        try { new RegExp(v.pattern); } catch { fail(`variable "${v.name}" has an invalid pattern`); }
      }
    }
  });

  if (!Array.isArray(d.panels)) fail('panels must be a list');
  if (d.panels.length > MAX_PANELS) fail(`a dashboard holds at most ${MAX_PANELS} panels`);
  const ids = new Set<number>();
  d.panels.forEach((p, i) => {
    if (!isObj(p) || !isInt(p.id, 1)) fail(`panel ${i + 1} needs a positive integer id`);
    if (ids.has(p.id)) fail(`panel id ${p.id} appears twice`);
    ids.add(p.id);
    if (typeof p.type !== 'string' || !p.type) fail(`panel ${p.id} needs a type`);
    if (typeof p.title !== 'string') fail(`panel ${p.id} needs a title`);
    const g = p.gridPos;
    if (!isObj(g) || !isInt(g.x, 0) || !isInt(g.y, 0) || !isInt(g.w, 1) || !isInt(g.h, 1) || g.x + g.w > 24) {
      fail(`panel ${p.id} must fit the 24-column grid`);
    }
    if (p.datasource !== undefined && typeof p.datasource !== 'string') fail(`panel ${p.id} has an invalid datasource`);
    if (!Array.isArray(p.targets)) fail(`panel ${p.id} needs a list of targets`);
    const refs = new Set<string>();
    for (const t of p.targets) {
      if (!isObj(t) || typeof t.refId !== 'string' || !t.refId) fail(`panel ${p.id} has a target without refId`);
      if (refs.has(t.refId)) fail(`panel ${p.id} has refId ${t.refId} twice`);
      refs.add(t.refId);
    }
    if (p.options !== undefined && !isObj(p.options)) fail(`panel ${p.id} options must be an object`);
  });

  if (d.access !== undefined) {
    const ok = isObj(d.access) && Array.isArray(d.access.viewers) && d.access.viewers.every((e) =>
      isObj(e) && Object.keys(e).length === 1 && ['role', 'user', 'group'].some((k) => typeof (e as Record<string, unknown>)[k] === 'string'));
    if (!ok) fail('access.viewers entries must be { role }, { user } or { group }');
  }
  return d;
}

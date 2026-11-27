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

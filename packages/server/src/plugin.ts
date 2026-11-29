import type { DataFrame, ResolvedVariable, TimeRange } from '@tesserajs/core';

/** Loose JSON Schema object; drives the editor's config and query forms. */
export type JSONSchema = Record<string, unknown>;

export interface QueryContext {
  timeRange: TimeRange;
  /** Bucket size from panel width and time range. */
  intervalMs: number;
  maxDataPoints: number;
  /** Variable values already checked by validateVariables. */
  vars: Record<string, ResolvedVariable>;
  /** Set by the host from the logged-in user (e.g. tenant id); never from the browser. */
  scope?: string | number;
  /** Cancelled when the panel unmounts or refreshes. */
  signal: AbortSignal;
}

export interface TestResult {
  ok: boolean;
  message: string;
}

/** A live connection to one configured datasource, created once and reused. */
export interface DatasourceInstance<Q> {
  query(query: Q, ctx: QueryContext): Promise<DataFrame[]>;
  testConnection(): Promise<TestResult>;
  dispose(): Promise<void>;
  /** Tables and columns this connection can read, for the editor's SQL autocomplete. Optional. */
  schema?(signal: AbortSignal): Promise<SchemaInfo>;
}

export interface SchemaInfo {
  /** Names as a query would write them: "orders", or "audit.events" outside the default schema. */
  tables: Array<{ name: string; columns: Array<{ name: string; type: string }> }>;
}

/** Groups (table, column, type) rows, as information_schema returns them, into SchemaInfo. */
export function schemaFromRows(rows: Array<[string, string, string]>): SchemaInfo {
  const tables = new Map<string, Array<{ name: string; type: string }>>();
  for (const [table, name, type] of rows) {
    let cols = tables.get(table);
    if (!cols) tables.set(table, (cols = []));
    cols.push({ name, type });
  }
  return { tables: [...tables].map(([name, columns]) => ({ name, columns })) };
}

/**
 * Every datasource is a plugin with this server-side contract, so adding a new
 * source never touches core. Queries run only on the server.
 */
export interface DatasourcePlugin<Config, Q> {
  type: string;
  configSchema: JSONSchema;
  querySchema: JSONSchema;
  /** Config fields that are encrypted at rest and never returned by the API. */
  secretFields: Array<keyof Config & string>;
  create(config: Config): DatasourceInstance<Q>;
}

/**
 * An error whose message is safe to show any user. Other errors (driver errors
 * that may echo SQL or schema names) are only shown to editors.
 */
export class SafeQueryError extends Error {
  override name = 'SafeQueryError';
}

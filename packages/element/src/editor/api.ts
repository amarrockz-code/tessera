import type { DataFrame } from '@tesserajs/core';

export interface DatasourceInfo {
  id: string;
  type: string;
  name: string;
  source: 'config' | 'store';
  /** Set for datasource admins only. */
  config?: Record<string, unknown>;
  secretFields?: string[];
  updatedAt?: string;
}

export interface PluginInfo {
  type: string;
  configSchema: Record<string, unknown>;
  querySchema: Record<string, unknown>;
  secretFields: string[];
}

export interface DatasourceList {
  datasources: DatasourceInfo[];
  plugins: PluginInfo[];
  canManage: boolean;
}

/** Datasource lists and table names, fetched once per page until a datasource changes. */
const cache = new Map<string, Promise<unknown>>();

export function getJson<T>(url: string): Promise<T> {
  let p = cache.get(url);
  if (!p) {
    p = request(url);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p as Promise<T>;
}

/** After a datasource is added, edited or deleted. */
export const forgetDatasources = () => {
  for (const k of [...cache.keys()]) if (k.includes('/datasources')) cache.delete(k);
};

export async function request<T>(url: string, init?: { method: string; body?: unknown }): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...(init
      ? { method: init.method, ...(init.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }) }
      : {}),
  });
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status, body });
  return body;
}

/** Runs one unsaved query through /query/adhoc and returns its frames (needs query.adhoc). */
export async function runAdhoc(api: string, datasource: string, query: Record<string, unknown>): Promise<DataFrame[]> {
  const body = await request<{ results: Array<{ frames?: DataFrame[]; error?: string }> }>(`${api}/query/adhoc`, {
    method: 'POST',
    body: { datasource, targets: [{ ...query, refId: 'A' }], timeRange: { from: 'now-6h', to: 'now' }, variables: [], vars: {} },
  });
  const r = body.results[0];
  if (r?.error) throw new Error(r.error);
  return r?.frames ?? [];
}

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

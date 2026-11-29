import type { AccessEntry, Dashboard } from '@tesserajs/core';

export interface CreateDashboardOptions {
  title: string;
  /** Default: from the title, plus a short random suffix. */
  uid?: string;
  /** Who besides editors may view it, e.g. [{ role: 'admin' }]. Without it only editors see it. */
  viewers?: AccessEntry[];
  time?: { from: string; to: string };
}

/**
 * Creates an empty dashboard for a "New dashboard" button (needs dashboard.edit and a writable
 * store; GET /dashboards says so in `canCreate`). Show it with <tessera-dashboard uid> and Edit.
 */
export async function createDashboard(api: string, options: CreateDashboardOptions): Promise<Dashboard> {
  // Imported here so core (shared with the editor chunk) stays out of the viewer's first load.
  const { SCHEMA_VERSION } = await import('@tesserajs/core');
  const title = options.title.trim();
  const base = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'dashboard';
  const uid = options.uid ?? `${base}-${Math.random().toString(36).slice(2, 7)}`;
  const dashboard: Dashboard = {
    uid,
    title,
    schemaVersion: SCHEMA_VERSION,
    time: options.time ?? { from: 'now-6h', to: 'now' },
    variables: [],
    panels: [],
    ...(options.viewers ? { access: { viewers: options.viewers } } : {}),
  };
  const res = await fetch(`${api}/dashboards/${encodeURIComponent(uid)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ dashboard, expectedVersion: 0, message: 'Created' }),
  });
  const body = (await res.json()) as { dashboard?: Dashboard; error?: string };
  if (!res.ok || !body.dashboard) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.dashboard;
}

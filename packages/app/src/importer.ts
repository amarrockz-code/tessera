import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateDashboard, type Dashboard } from '@tesserajs/core';
import { datasourcesOf, fromGrafana, isGrafanaDashboard, mapDatasources, type DatasourceNeed } from '@tesserajs/server';

/**
 * Turns an import source (a Tessera or Grafana file, a grafana.com dashboard id, or a built-in
 * template) into a Tessera dashboard plus the datasources it needs mapped. Saving goes through
 * Tessera's API afterwards, with its usual checks.
 */

export interface Template {
  id: string;
  title: string;
  description: string;
  datasources: DatasourceNeed[];
  dashboard: Dashboard;
}

export type ImportSource = { json: unknown } | { grafanaId: number; revision?: number } | { template: string };

export interface ImportResult {
  kind: 'tessera' | 'grafana' | 'template';
  /** What was imported, to send back with the datasource choices (so a download isn't repeated). */
  source: ImportSource;
  dashboard: Dashboard;
  datasources: DatasourceNeed[];
  warnings: string[];
}

export class ImportError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const templatesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');

/** The templates shipped in templates/, read once. */
let templates: Template[] | undefined;
export function listTemplates(): Template[] {
  templates ??= readdirSync(templatesDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(path.join(templatesDir, f), 'utf8')) as Template)
    .sort((a, b) => a.title.localeCompare(b.title));
  return templates;
}

const GRAFANA_API = 'https://grafana.com/api/dashboards';
const MAX_DOWNLOAD = 10_000_000;

/** Downloads a dashboard's JSON from grafana.com. Only that host is ever contacted. */
async function fromGrafanaCom(id: number, revision: number | undefined, fetchImpl: typeof fetch): Promise<unknown> {
  if (!Number.isInteger(id) || id < 1 || id > 1e9) throw new ImportError(400, 'A grafana.com dashboard id is a whole number');
  if (revision !== undefined && (!Number.isInteger(revision) || revision < 1 || revision > 1e6)) throw new ImportError(400, 'Revision must be a whole number');
  let res: Response;
  try {
    res = await fetchImpl(`${GRAFANA_API}/${id}/revisions/${revision ?? 'latest'}/download`, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      headers: { accept: 'application/json' },
    });
  } catch {
    throw new ImportError(502, 'Could not reach grafana.com; check this server can make outgoing HTTPS requests');
  }
  if (res.status === 404) throw new ImportError(404, `grafana.com has no dashboard ${id}${revision ? ` with revision ${revision}` : ''}`);
  if (!res.ok) throw new ImportError(502, `grafana.com answered ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_DOWNLOAD) throw new ImportError(413, 'That dashboard is too large to import');
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ImportError(502, 'grafana.com did not send JSON');
  }
}

function checked(d: unknown): Dashboard {
  try {
    return validateDashboard(d);
  } catch (err) {
    throw new ImportError(400, `Not a dashboard Tessera can open: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * Converts a source. With `map` (key → datasource id) the dashboard comes back with its
 * datasources replaced; keys left out of the map stay as they are.
 */
export async function prepareImport(
  source: ImportSource,
  map: Record<string, string> | undefined,
  existing: Array<{ id: string; type: string; name: string }>,
  fetchImpl: typeof fetch,
): Promise<ImportResult> {
  let result: Omit<ImportResult, 'source'>;
  let kept: ImportSource = source;

  if ('template' in source) {
    const t = listTemplates().find((x) => x.id === source.template);
    if (!t) throw new ImportError(404, 'No such template');
    result = { kind: 'template', dashboard: checked(t.dashboard), datasources: t.datasources, warnings: [] };
  } else {
    let json: unknown;
    if ('grafanaId' in source) {
      json = await fromGrafanaCom(source.grafanaId, source.revision, fetchImpl);
      kept = { json };
    } else {
      json = source.json;
    }
    const inner = json && typeof json === 'object' && 'dashboard' in json && !Array.isArray((json as Record<string, unknown>).variables)
      ? (json as Record<string, unknown>).dashboard
      : json;
    if (isGrafanaDashboard(json)) {
      const g = fromGrafana(json);
      result = { kind: 'grafana', dashboard: checked(g.dashboard), datasources: g.datasources, warnings: g.warnings };
    } else {
      const d = checked(inner);
      const { version: _v, ...rest } = d;
      // A Tessera file names datasources by id: those this install has are already mapped.
      const ids = new Set(existing.map((e) => e.id));
      const needs = datasourcesOf(d).map((key) => ({ key, label: ids.has(key) ? `${key} (exists here)` : key }));
      result = { kind: 'tessera', dashboard: rest, datasources: needs, warnings: [] };
    }
  }

  if (map) {
    for (const [key, id] of Object.entries(map)) {
      if (typeof id !== 'string' || !existing.some((e) => e.id === id)) throw new ImportError(400, `Datasource "${String(id)}" for ${key} does not exist`);
    }
    result.dashboard = mapDatasources(result.dashboard, map);
  }
  return { ...result, source: kept };
}

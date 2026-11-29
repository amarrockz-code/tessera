import type { Dashboard } from '@tesserajs/core';

/** Read side of dashboard storage; all the viewer needs. */
export interface DashboardStore {
  list(): Promise<Dashboard[]>;
  get(uid: string): Promise<Dashboard | undefined>;
}

export interface SaveOptions {
  /** The version the editor started from; 0 creates a new dashboard. A mismatch throws VersionConflictError. */
  expectedVersion: number;
  userId?: string;
  message?: string;
}

export interface DashboardVersionInfo {
  version: number;
  createdAt: string;
  createdBy: string | null;
  message: string | null;
}

/** Storage for the editor: saves keep every version, and a stale save is refused rather than overwriting. */
export interface WritableDashboardStore extends DashboardStore {
  /** Returns the dashboard as stored, with its new `version`. */
  save(dashboard: Dashboard, options: SaveOptions): Promise<Dashboard>;
  delete(uid: string): Promise<boolean>;
  /** Newest first. */
  versions(uid: string): Promise<DashboardVersionInfo[]>;
  getVersion(uid: string, version: number): Promise<Dashboard | undefined>;
}

export class VersionConflictError extends Error {
  override name = 'VersionConflictError';
  /** The stored version, or null when the dashboard doesn't exist. */
  constructor(readonly currentVersion: number | null) {
    super(currentVersion === null ? 'Dashboard does not exist' : `Dashboard changed since you opened it (now version ${currentVersion})`);
  }
}

/** A datasource as the server uses it, secrets decrypted. Never sent to a browser. */
export interface StoredDatasource {
  id: string;
  type: string;
  name: string;
  /** Plugin config without the secret fields. */
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  updatedAt: string;
}

/** What the datasource admin may show: which secrets are set, not their values. */
export interface DatasourceSummary {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  secretFields: string[];
  updatedAt: string;
}

export interface DatasourceInput {
  id: string;
  type: string;
  name: string;
  config: Record<string, unknown>;
  /** A string sets the secret, null clears it, an absent field keeps the stored value. */
  secrets?: Record<string, string | null>;
}

export interface DatasourceStore {
  listDatasources(): Promise<DatasourceSummary[]>;
  getDatasource(id: string): Promise<StoredDatasource | undefined>;
  saveDatasource(input: DatasourceInput): Promise<DatasourceSummary>;
  deleteDatasource(id: string): Promise<boolean>;
}

/** Same pattern the handler routes accept. */
export const UID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

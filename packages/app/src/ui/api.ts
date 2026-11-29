/** The signed-in user, as /api/session returns it. */
export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'viewer' | 'editor' | 'admin';
}

export interface Session {
  user: SessionUser | null;
  setupNeeded: boolean;
  datasources: boolean;
}

export interface Folder {
  id: string;
  title: string;
}

export interface Library {
  folders: Folder[];
  placement: Record<string, string>;
  starred: string[];
  recent: string[];
}

export interface DashboardItem {
  uid: string;
  title: string;
}

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, out.error ?? `Request failed (${res.status})`);
  return out;
}

export const get = <T>(url: string) => request<T>('GET', url);
export const post = <T>(url: string, body: unknown = {}) => request<T>('POST', url, body);

export const isEditor = (u: SessionUser) => u.role === 'editor' || u.role === 'admin';

export const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A readable, unique-enough uid from a title: "sales-overview-k3f9". */
export function newUid(title: string): string {
  const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const tail = Math.random().toString(36).slice(2, 6);
  return slug ? `${slug}-${tail}` : `dashboard-${tail}`;
}

/** Twelve random letters and digits, for passwords an admin hands out. */
export function randomPassword(): string {
  const chars = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}

/** Moves to an app path; the shell listens for it. */
export function navigate(from: EventTarget, to: string, replace = false) {
  from.dispatchEvent(new CustomEvent('navigate', { detail: { to, replace }, bubbles: true, composed: true }));
}

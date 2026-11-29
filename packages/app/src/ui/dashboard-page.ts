import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import { ApiError, get, isEditor, message, navigate, request, type DashboardItem, type Folder, type Library, type SessionUser } from './api.js';
import { controls, dialogStyles, openDialogs } from './styles.js';

type AccessEntry = { role: string } | { user: string } | { group: string };

interface FullDashboard {
  uid: string;
  title: string;
  version?: number;
  time: { from: string; to: string };
  access?: { viewers: AccessEntry[] };
  [key: string]: unknown;
}

interface Person {
  id: string;
  name: string;
  email: string;
}

const TIME_RANGES: Array<[string, string]> = [
  ['now-1h', 'Last hour'], ['now-6h', 'Last 6 hours'], ['now-24h', 'Last 24 hours'], ['now-7d', 'Last 7 days'],
  ['now-30d', 'Last 30 days'], ['now-90d', 'Last 90 days'], ['now-1y', 'Last year'], ['now-5y', 'Last 5 years'],
];

/** Time range and variable values live in the URL, so a view can be bookmarked or shared. */
function readUrl(): { from?: string; to?: string; vars?: string } {
  const q = new URLSearchParams(location.search);
  const vars = q.get('vars');
  let valid: string | undefined;
  if (vars) {
    try {
      const v = JSON.parse(vars) as unknown;
      if (v && typeof v === 'object' && !Array.isArray(v)) valid = JSON.stringify(v);
    } catch {
      // a broken link: start from the dashboard's own values
    }
  }
  return { from: q.get('from') ?? undefined, to: q.get('to') ?? undefined, vars: valid };
}

function writeUrl(change: Record<string, string | undefined>) {
  const q = new URLSearchParams(location.search);
  for (const [k, v] of Object.entries(change)) {
    if (v === undefined) q.delete(k);
    else q.set(k, v);
  }
  const search = q.toString();
  history.replaceState(history.state, '', `${location.pathname}${search ? `?${search}` : ''}`);
}

export class TesseraDashboardPage extends LitElement {
  static override properties = {
    user: { attribute: false },
    uid: { type: String },
    item: { state: true },
    library: { state: true },
    ready: { state: true },
    missing: { state: true },
    error: { state: true },
    rev: { state: true },
    settings: { state: true },
  };
  declare user: SessionUser;
  declare uid: string;
  declare item: DashboardItem | undefined;
  declare library: Library | undefined;
  declare ready: boolean;
  declare missing: boolean;
  declare error: string;
  /** Bumped after a settings save, to load the dashboard again. */
  declare rev: number;
  declare settings: boolean;

  constructor() {
    super();
    this.uid = '';
    this.ready = false;
    this.missing = false;
    this.error = '';
    this.rev = 0;
    this.settings = false;
  }

  static override styles = [controls, css`
    :host { display: grid; gap: 12px; }
    .bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .crumbs { color: var(--tessera-text-muted); font-size: 13px; }
    .crumbs a { color: var(--tessera-text-muted); text-decoration: none; }
    .crumbs a:hover { color: var(--tessera-accent); }
    .star { box-shadow: none; padding: 2px 6px; font-size: 18px; line-height: 1; color: var(--tessera-text-muted); }
    .star[aria-pressed='true'] { box-shadow: none; color: #d4a017; }
    tessera-dashboard { display: block; --tessera-padding: 0; }
  `];

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has('uid') && this.uid) void this.load();
  }

  private async load() {
    this.ready = false;
    this.missing = false;
    this.error = '';
    try {
      // The element is a separate chunk: only pages that show a dashboard load it.
      const [list, library] = await Promise.all([
        get<{ dashboards: DashboardItem[] }>('/tessera/dashboards'),
        get<Library>('/api/library'),
        import('@tesserajs/element'),
      ]);
      this.item = list.dashboards.find((d) => d.uid === this.uid);
      this.library = library;
      if (!this.item) {
        this.missing = true;
        return;
      }
      this.ready = true;
      void request('POST', `/api/recent/${encodeURIComponent(this.uid)}`).catch(() => {});
    } catch (err) {
      this.error = message(err);
    }
  }

  private async toggleStar() {
    if (!this.library) return;
    const on = !this.library.starred.includes(this.uid);
    this.library = { ...this.library, starred: on ? [...this.library.starred, this.uid] : this.library.starred.filter((u) => u !== this.uid) };
    await request(on ? 'PUT' : 'DELETE', `/api/stars/${encodeURIComponent(this.uid)}`).catch((err: unknown) => (this.error = message(err)));
  }

  private async exportJson() {
    try {
      const { dashboard } = await get<{ dashboard: FullDashboard }>(`/tessera/dashboards/${encodeURIComponent(this.uid)}`);
      const { version: _version, ...rest } = dashboard;
      const url = URL.createObjectURL(new Blob([`${JSON.stringify(rest, null, 2)}\n`], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.uid}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      this.error = message(err);
    }
  }

  override render() {
    if (this.error) return html`<p class="error" role="alert">${this.error}</p>`;
    if (this.missing) {
      return html`<div class="card"><h1>Dashboard not found</h1>
        <p class="muted">It does not exist, or it is not shared with you. <a href="/">Back to dashboards</a></p></div>`;
    }
    if (!this.ready || !this.item || !this.library) return nothing;
    const starred = this.library.starred.includes(this.uid);
    const folder = this.library.folders.find((f) => f.id === this.library!.placement[this.uid]);
    const url = readUrl();
    return html`
      <div class="bar">
        <nav class="crumbs" aria-label="Breadcrumb"><a href="/">Dashboards</a> › ${folder?.title ?? 'General'}</nav>
        <button class="star" aria-pressed=${starred ? 'true' : 'false'} aria-label=${starred ? 'Unstar this dashboard' : 'Star this dashboard'}
          @click=${this.toggleStar}>${starred ? '★' : '☆'}</button>
        <span class="spacer"></span>
        ${isEditor(this.user) ? html`<button class="small" @click=${this.exportJson}>Export JSON</button>
          <button class="small" @click=${() => (this.settings = true)}>Settings</button>` : nothing}
      </div>
      ${keyed(this.rev, html`<tessera-dashboard
        api="/tessera"
        uid=${this.uid}
        time-from=${url.from ?? nothing}
        time-to=${url.to ?? nothing}
        vars=${url.vars ?? nothing}
        @tessera:time-change=${(e: CustomEvent<{ from: string; to: string }>) => writeUrl({ from: e.detail.from, to: e.detail.to })}
        @tessera:vars-change=${(e: CustomEvent<{ vars: Record<string, unknown> }>) => writeUrl({ vars: JSON.stringify(e.detail.vars) })}
        @tessera:saved=${(e: CustomEvent<{ dashboard: { title: string } }>) => {
          if (this.item) this.item = { ...this.item, title: e.detail.dashboard.title };
        }}
      ></tessera-dashboard>`)}
      ${this.settings
        ? html`<tessera-dashboard-settings
            .uid=${this.uid}
            .folders=${this.library.folders}
            .folderId=${folder?.id ?? ''}
            @close=${() => (this.settings = false)}
            @saved=${() => {
              this.settings = false;
              this.rev += 1;
              void this.load();
            }}
            @deleted=${() => navigate(this, '/', true)}
          ></tessera-dashboard-settings>`
        : nothing}
    `;
  }
}

/**
 * Title, folder, default time range and who can view, without JSON; also deleting the dashboard.
 * Saves through Tessera's API with the version it loaded, so a concurrent edit is refused, not lost.
 */
export class TesseraDashboardSettings extends LitElement {
  static override properties = {
    uid: { attribute: false },
    folders: { attribute: false },
    folderId: { attribute: false },
    dashboard: { state: true },
    people: { state: true },
    error: { state: true },
    busy: { state: true },
    confirmDelete: { state: true },
  };
  declare uid: string;
  declare folders: Folder[];
  declare folderId: string;
  declare dashboard: FullDashboard | undefined;
  declare people: Person[];
  declare error: string;
  declare busy: boolean;
  declare confirmDelete: boolean;

  constructor() {
    super();
    this.folders = [];
    this.folderId = '';
    this.people = [];
    this.error = '';
    this.busy = false;
    this.confirmDelete = false;
  }

  static override styles = [controls, dialogStyles, css`
    fieldset { border: 0; margin: 0; padding: 0; display: grid; gap: 8px; }
    legend { font-weight: 600; font-size: 13px; margin-bottom: 6px; }
    legend small { font-weight: 400; }
    .danger-zone { display: flex; align-items: center; gap: 10px; padding-top: 4px; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  override updated() {
    openDialogs(this.renderRoot);
  }

  private async load() {
    try {
      const [d, p] = await Promise.all([
        get<{ dashboard: FullDashboard }>(`/tessera/dashboards/${encodeURIComponent(this.uid)}`),
        get<{ people: Person[] }>('/api/people'),
      ]);
      this.dashboard = d.dashboard;
      this.people = p.people;
    } catch (err) {
      this.error = message(err);
    }
  }

  private close() {
    this.dispatchEvent(new CustomEvent('close'));
  }

  private async save(e: Event) {
    e.preventDefault();
    const d = this.dashboard;
    if (!d) return;
    const form = new FormData(e.target as HTMLFormElement);
    const viewerIds = new Set(form.getAll('person').map(String));
    // Entries the form does not show (groups, other roles) are kept as they were.
    const kept = (d.access?.viewers ?? []).filter((v) => !('user' in v) && !('role' in v && v.role === 'viewer'));
    const viewers: AccessEntry[] = [
      ...(form.get('viewer-role') ? [{ role: 'viewer' }] : []),
      ...[...viewerIds].map((id) => ({ user: id })),
      ...kept,
    ];
    const { version, ...rest } = d;
    const next = { ...rest, title: String(form.get('title')).trim(), time: { from: String(form.get('time')), to: 'now' }, access: { viewers } };
    this.busy = true;
    this.error = '';
    try {
      await request('PUT', `/tessera/dashboards/${encodeURIComponent(this.uid)}`, { dashboard: next, expectedVersion: version ?? 0, message: 'Settings' });
      const folderId = String(form.get('folder'));
      if (folderId !== this.folderId) await request('PUT', `/api/dashboards/${encodeURIComponent(this.uid)}/folder`, { folderId: folderId || null });
      this.dispatchEvent(new CustomEvent('saved'));
    } catch (err) {
      this.error = err instanceof ApiError && err.status === 409
        ? 'Someone saved this dashboard while you had it open. Close this, then try again.'
        : message(err);
    } finally {
      this.busy = false;
    }
  }

  private async deleteDashboard() {
    this.busy = true;
    this.error = '';
    try {
      await request('DELETE', `/tessera/dashboards/${encodeURIComponent(this.uid)}`);
      this.dispatchEvent(new CustomEvent('deleted'));
    } catch (err) {
      this.error = message(err);
      this.busy = false;
    }
  }

  override render(): TemplateResult {
    const d = this.dashboard;
    const viewers = d?.access?.viewers ?? [];
    const has = (id: string) => viewers.some((v) => 'user' in v && v.user === id);
    const ranges = d && !TIME_RANGES.some(([v]) => v === d.time.from) ? [[d.time.from, d.time.from] as [string, string], ...TIME_RANGES] : TIME_RANGES;
    return html`<dialog aria-label="Dashboard settings" @close=${() => this.close()}>
      <h2>Dashboard settings</h2>
      ${!d
        ? html`<p class="error" role="alert">${this.error || nothing}</p>`
        : html`<form @submit=${this.save}>
            <label>Title<input name="title" required maxlength="100" .value=${d.title} /></label>
            <label>Folder<select name="folder">
              <option value="" ?selected=${!this.folderId}>General</option>
              ${this.folders.map((f) => html`<option value=${f.id} ?selected=${f.id === this.folderId}>${f.title}</option>`)}
            </select></label>
            <label>Default time range<select name="time">
              ${ranges.map(([v, label]) => html`<option value=${v} ?selected=${v === d.time.from}>${label}</option>`)}
            </select></label>
            <fieldset>
              <legend>Who can view <small class="muted">(editors and admins see every dashboard)</small></legend>
              <label class="check"><input type="checkbox" name="viewer-role" ?checked=${viewers.some((v) => 'role' in v && v.role === 'viewer')} />Everyone with the viewer role</label>
              ${this.people.length
                ? html`<div class="picker" role="group" aria-label="People">
                    ${this.people.map((p) => html`<label class="check"><input type="checkbox" name="person" value=${p.id} ?checked=${has(p.id)} />${p.name} <span class="muted">${p.email}</span></label>`)}
                  </div>`
                : nothing}
            </fieldset>
            <p class="error" role="alert">${this.error || nothing}</p>
            <div class="danger-zone">
              ${this.confirmDelete
                ? html`<span>Delete “${d.title}” and its history?</span>
                    <button type="button" class="danger" ?disabled=${this.busy} @click=${this.deleteDashboard}>Yes, delete</button>
                    <button type="button" @click=${() => (this.confirmDelete = false)}>Keep it</button>`
                : html`<button type="button" class="danger small" @click=${() => (this.confirmDelete = true)}>Delete dashboard</button>`}
            </div>
            <div class="actions">
              <button type="button" @click=${() => this.close()}>Cancel</button>
              <button class="primary" ?disabled=${this.busy}>Save</button>
            </div>
          </form>`}
    </dialog>`;
  }
}

if (!customElements.get('tessera-dashboard-page')) customElements.define('tessera-dashboard-page', TesseraDashboardPage);
if (!customElements.get('tessera-dashboard-settings')) customElements.define('tessera-dashboard-settings', TesseraDashboardSettings);

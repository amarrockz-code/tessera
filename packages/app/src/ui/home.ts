import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import {
  ApiError, get, isEditor, message, navigate, newUid, post, request,
  type DashboardItem, type Folder, type Library, type SessionUser,
} from './api.js';
import { controls, dialogStyles, openDialogs } from './styles.js';

type Dialog =
  | { kind: 'new-dashboard' }
  | { kind: 'new-folder' }
  | { kind: 'rename-folder'; folder: Folder }
  | { kind: 'delete-folder'; folder: Folder }
  | { kind: 'import-copy'; dashboard: Record<string, unknown> };

/** Viewers of a new dashboard: everyone with the viewer role. Editors and admins see every dashboard. */
const DEFAULT_ACCESS = { viewers: [{ role: 'viewer' }] };

/** Dashboards the user may see (Tessera's access check), arranged by the app's folders, stars and recents. */
export class TesseraHomePage extends LitElement {
  static override properties = {
    user: { attribute: false },
    query: { type: String },
    dashboards: { state: true },
    library: { state: true },
    canCreate: { state: true },
    dialog: { state: true },
    error: { state: true },
    dialogError: { state: true },
    busy: { state: true },
  };
  declare user: SessionUser;
  declare query: string;
  declare dashboards: DashboardItem[] | undefined;
  declare library: Library;
  declare canCreate: boolean;
  declare dialog: Dialog | null;
  declare error: string;
  declare dialogError: string;
  declare busy: boolean;

  constructor() {
    super();
    this.query = '';
    this.dashboards = undefined;
    this.library = { folders: [], placement: {}, starred: [], recent: [] };
    this.canCreate = false;
    this.dialog = null;
    this.error = '';
    this.dialogError = '';
    this.busy = false;
  }

  static override styles = [controls, dialogStyles, css`
    :host { display: grid; gap: 24px; max-width: 1100px; }
    section { display: grid; gap: 10px; }
    .head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
    li { display: flex; align-items: center; gap: 8px; padding: 10px 14px; border-radius: var(--tessera-control-radius); box-shadow: var(--tessera-raised-shadow); }
    li a { flex: 1; color: var(--tessera-text); text-decoration: none; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li a:hover { color: var(--tessera-accent); }
    li .where { color: var(--tessera-text-muted); font-size: 13px; }
    .star { box-shadow: none; padding: 2px 6px; font-size: 18px; line-height: 1; color: var(--tessera-text-muted); }
    .star[aria-pressed='true'] { box-shadow: none; color: #d4a017; }
    .empty { color: var(--tessera-text-muted); padding: 4px 2px; }
    .folder-tools { display: flex; gap: 4px; }
    input[type='file'] { display: none; }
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
      const [list, library] = await Promise.all([
        get<{ dashboards: DashboardItem[]; canCreate: boolean }>('/tessera/dashboards'),
        get<Library>('/api/library'),
      ]);
      this.dashboards = [...list.dashboards].sort((a, b) => a.title.localeCompare(b.title));
      this.canCreate = list.canCreate;
      this.library = library;
    } catch (err) {
      this.error = message(err);
    }
  }

  private async toggleStar(d: DashboardItem) {
    const on = !this.library.starred.includes(d.uid);
    const starred = on ? [...this.library.starred, d.uid] : this.library.starred.filter((u) => u !== d.uid);
    this.library = { ...this.library, starred };
    try {
      await request(on ? 'PUT' : 'DELETE', `/api/stars/${encodeURIComponent(d.uid)}`);
    } catch (err) {
      this.error = message(err);
      void this.load();
    }
  }

  private close() {
    this.dialog = null;
    this.dialogError = '';
  }

  /** Runs a dialog's action: keeps the dialog open with the message on failure. */
  private async act(e: Event, fn: (values: Record<string, string>) => Promise<void>) {
    e.preventDefault();
    this.busy = true;
    this.dialogError = '';
    try {
      await fn(Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>);
    } catch (err) {
      this.dialogError = message(err);
    } finally {
      this.busy = false;
    }
  }

  private async create(v: Record<string, string>) {
    const title = v.title!.trim();
    const uid = newUid(title);
    // core is shared with the element's chunk; loading it here keeps it out of the first page load.
    const { SCHEMA_VERSION } = await import('@tesserajs/core');
    const dashboard = { uid, title, schemaVersion: SCHEMA_VERSION, time: { from: 'now-24h', to: 'now' }, variables: [], panels: [], access: DEFAULT_ACCESS };
    await request('PUT', `/tessera/dashboards/${uid}`, { dashboard, expectedVersion: 0 });
    if (v.folder) await request('PUT', `/api/dashboards/${uid}/folder`, { folderId: v.folder });
    this.close();
    navigate(this, `/d/${uid}`);
  }

  /** Imports a dashboard file under its own uid; when that uid exists, offers a copy. */
  private async importFile(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.error = '';
    try {
      const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
      const dashboard = (parsed.dashboard && typeof parsed.dashboard === 'object' ? parsed.dashboard : parsed) as Record<string, unknown>;
      if (typeof dashboard.uid !== 'string' || typeof dashboard.title !== 'string') throw new Error('That file is not a Tessera dashboard (no uid or title)');
      delete dashboard.version;
      try {
        await request('PUT', `/tessera/dashboards/${encodeURIComponent(dashboard.uid)}`, { dashboard, expectedVersion: 0 });
        navigate(this, `/d/${dashboard.uid}`);
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) this.dialog = { kind: 'import-copy', dashboard };
        else throw err;
      }
    } catch (err) {
      this.error = `Not imported: ${message(err)}`;
    }
  }

  private async importCopy(dashboard: Record<string, unknown>) {
    const title = `${String(dashboard.title)} (copy)`;
    const uid = newUid(title);
    await request('PUT', `/tessera/dashboards/${uid}`, { dashboard: { ...dashboard, uid, title }, expectedVersion: 0 });
    this.close();
    navigate(this, `/d/${uid}`);
  }

  private row(d: DashboardItem, where?: string): TemplateResult {
    const starred = this.library.starred.includes(d.uid);
    return html`<li>
      <button class="star" aria-pressed=${starred ? 'true' : 'false'} aria-label=${`${starred ? 'Unstar' : 'Star'} ${d.title}`}
        @click=${() => this.toggleStar(d)}>${starred ? '★' : '☆'}</button>
      <a href=${`/d/${encodeURIComponent(d.uid)}`}>${d.title}</a>
      ${where ? html`<span class="where">${where}</span>` : nothing}
    </li>`;
  }

  private folderTitle(uid: string) {
    const id = this.library.placement[uid];
    return this.library.folders.find((f) => f.id === id)?.title;
  }

  private renderDialog(): TemplateResult | typeof nothing {
    const d = this.dialog;
    if (!d) return nothing;
    const err = html`<p class="error" role="alert">${this.dialogError || nothing}</p>`;
    const buttons = (label: string, cls = 'primary') => html`<div class="actions">
      <button type="button" @click=${() => this.close()}>Cancel</button>
      <button class=${cls} ?disabled=${this.busy}>${label}</button>
    </div>`;
    let body: TemplateResult;
    if (d.kind === 'new-dashboard') {
      body = html`<h2>New dashboard</h2>
        <form @submit=${(e: Event) => this.act(e, (v) => this.create(v))}>
          <label>Title<input name="title" required maxlength="100" /></label>
          <label>Folder<select name="folder">
            <option value="">General</option>
            ${this.library.folders.map((f) => html`<option value=${f.id}>${f.title}</option>`)}
          </select></label>
          <p class="muted">It opens empty: use Edit to add panels.</p>
          ${err}${buttons('Create')}
        </form>`;
    } else if (d.kind === 'new-folder' || d.kind === 'rename-folder') {
      const folder = d.kind === 'rename-folder' ? d.folder : undefined;
      body = html`<h2>${folder ? 'Rename folder' : 'New folder'}</h2>
        <form @submit=${(e: Event) => this.act(e, async (v) => {
          if (folder) await request('PATCH', `/api/folders/${folder.id}`, { title: v.title });
          else await post('/api/folders', { title: v.title });
          this.close();
          await this.load();
        })}>
          <label>Title<input name="title" required maxlength="100" .value=${folder?.title ?? ''} /></label>
          ${err}${buttons(folder ? 'Rename' : 'Create')}
        </form>`;
    } else if (d.kind === 'delete-folder') {
      body = html`<h2>Delete folder</h2>
        <form @submit=${(e: Event) => this.act(e, async () => {
          await request('DELETE', `/api/folders/${d.folder.id}`);
          this.close();
          await this.load();
        })}>
          <p>Delete the folder “${d.folder.title}”? Only an empty folder can be deleted.</p>
          ${err}${buttons('Delete', 'danger')}
        </form>`;
    } else {
      body = html`<h2>Dashboard exists</h2>
        <form @submit=${(e: Event) => this.act(e, () => this.importCopy(d.dashboard))}>
          <p>A dashboard with the id “${String(d.dashboard.uid)}” exists. Import this file as a copy?</p>
          ${err}${buttons('Import as a copy')}
        </form>`;
    }
    return html`<dialog aria-label=${d.kind} @close=${() => this.close()}>${body}</dialog>`;
  }

  override render() {
    if (this.error && !this.dashboards) return html`<p class="error" role="alert">${this.error}</p>`;
    const all = this.dashboards;
    if (!all) return nothing;
    const editor = isEditor(this.user);
    const byUid = new Map(all.map((d) => [d.uid, d]));
    const q = this.query.trim().toLowerCase();

    const head = html`<div class="head">
      <h1>Dashboards</h1>
      <span class="spacer"></span>
      ${editor ? html`<button @click=${() => (this.dialog = { kind: 'new-folder' })}>New folder</button>` : nothing}
      ${this.canCreate
        ? html`<button @click=${() => this.renderRoot.querySelector<HTMLInputElement>('input[type=file]')?.click()}>Import JSON</button>
            <input type="file" accept="application/json,.json" aria-label="Dashboard file" @change=${this.importFile} />
            <button class="primary" @click=${() => (this.dialog = { kind: 'new-dashboard' })}>New dashboard</button>`
        : nothing}
    </div>
    <p class="error" role="alert">${this.error || nothing}</p>`;

    if (q) {
      const found = all.filter((d) => d.title.toLowerCase().includes(q));
      return html`${head}
        <section aria-label="Search results">
          <h2>${found.length} ${found.length === 1 ? 'dashboard matches' : 'dashboards match'} “${this.query.trim()}”</h2>
          <ul>${found.map((d) => this.row(d, this.folderTitle(d.uid)))}</ul>
        </section>${this.renderDialog()}`;
    }

    const starred = this.library.starred.map((u) => byUid.get(u)).filter((d): d is DashboardItem => !!d);
    const recent = this.library.recent.map((u) => byUid.get(u)).filter((d): d is DashboardItem => !!d).slice(0, 5);
    const inFolder = (id: string | undefined) => all.filter((d) => this.library.placement[d.uid] === id);
    const general = all.filter((d) => !this.library.folders.some((f) => f.id === this.library.placement[d.uid]));

    return html`${head}
      ${starred.length ? html`<section aria-label="Starred"><h2>Starred</h2><ul>${starred.map((d) => this.row(d))}</ul></section>` : nothing}
      ${recent.length ? html`<section aria-label="Recent"><h2>Recently viewed</h2><ul>${recent.map((d) => this.row(d))}</ul></section>` : nothing}
      ${this.library.folders.map((f) => {
        const items = inFolder(f.id);
        return html`<section aria-label=${`Folder ${f.title}`}>
          <div class="head"><h2>${f.title}</h2>
            ${editor ? html`<span class="folder-tools">
              <button class="link small" aria-label=${`Rename folder ${f.title}`} @click=${() => (this.dialog = { kind: 'rename-folder', folder: f })}>Rename</button>
              <button class="link small" aria-label=${`Delete folder ${f.title}`} @click=${() => (this.dialog = { kind: 'delete-folder', folder: f })}>Delete</button>
            </span>` : nothing}
          </div>
          ${items.length ? html`<ul>${items.map((d) => this.row(d))}</ul>` : html`<p class="empty">No dashboards you can see here.</p>`}
        </section>`;
      })}
      <section aria-label="General">
        <h2>${this.library.folders.length ? 'General' : 'All dashboards'}</h2>
        ${general.length
          ? html`<ul>${general.map((d) => this.row(d))}</ul>`
          : html`<p class="empty">${all.length ? 'Every dashboard is in a folder.' : editor ? 'No dashboards yet. Create the first one.' : 'No dashboards are shared with you yet.'}</p>`}
      </section>
      ${this.renderDialog()}`;
  }
}

import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { ApiError, get, message, newUid, post, request, type Folder } from './api.js';
import { controls, dialogStyles, openDialogs } from './styles.js';

interface Need {
  key: string;
  type?: string;
  label: string;
}

interface TemplateInfo {
  id: string;
  title: string;
  description: string;
  datasources: Need[];
  panels: number;
}

interface Prepared {
  kind: 'tessera' | 'grafana' | 'template';
  source: Record<string, unknown>;
  dashboard: { uid: string; title: string; panels: unknown[] };
  datasources: Need[];
  warnings: string[];
}

interface DatasourceInfo {
  id: string;
  type: string;
  name: string;
}

type Tab = 'template' | 'file' | 'grafana';

const KIND_LABEL: Record<Prepared['kind'], string> = { tessera: 'Tessera dashboard', grafana: 'Grafana dashboard', template: 'Template' };

/** "1860", "https://grafana.com/grafana/dashboards/1860-node-exporter-full/" → 1860. */
export function grafanaId(input: string): number | undefined {
  const m = /^\s*(\d{1,9})\s*$/.exec(input) ?? /grafana\.com\/(?:grafana\/)?dashboards\/(\d{1,9})/.exec(input);
  return m ? Number(m[1]) : undefined;
}

/**
 * Import a dashboard: pick a template, a Tessera or Grafana file, or a grafana.com id; then choose
 * the datasources it should use, its title and folder. Fires `imported` with the uid, and `close`.
 */
export class TesseraImportDialog extends LitElement {
  static override properties = {
    folders: { attribute: false },
    tab: { state: true },
    templates: { state: true },
    datasources: { state: true },
    prepared: { state: true },
    choice: { state: true },
    error: { state: true },
    busy: { state: true },
  };
  declare folders: Folder[];
  declare tab: Tab;
  declare templates: TemplateInfo[] | undefined;
  declare datasources: DatasourceInfo[];
  declare prepared: Prepared | undefined;
  declare choice: Record<string, string>;
  declare error: string;
  declare busy: boolean;

  constructor() {
    super();
    this.folders = [];
    this.tab = 'template';
    this.datasources = [];
    this.choice = {};
    this.error = '';
    this.busy = false;
  }

  static override styles = [controls, dialogStyles, css`
    dialog { width: min(640px, calc(100vw - 32px)); }
    .tabs { display: flex; gap: 6px; margin-bottom: 16px; }
    .tabs button { flex: 1; }
    .templates { display: grid; gap: 10px; max-height: 50vh; overflow: auto; padding: 4px; }
    .template { display: grid; gap: 4px; text-align: left; padding: 12px 14px; white-space: normal; }
    .template strong { font-size: 14px; }
    .template span { color: var(--tessera-text-muted); font-size: 13px; }
    .summary { color: var(--tessera-text-muted); }
    details { font-size: 13px; }
    details ul { margin: 8px 0 0; padding-left: 20px; display: grid; gap: 4px; }
    .need { display: grid; gap: 6px; }
    .need small { color: var(--tessera-text-muted); font-weight: 400; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void Promise.all([
      get<{ templates: TemplateInfo[] }>('/api/templates').then((r) => (this.templates = r.templates)),
      get<{ datasources: DatasourceInfo[] }>('/tessera/datasources').then((r) => (this.datasources = r.datasources)),
    ]).catch((err: unknown) => (this.error = message(err)));
  }

  override updated() {
    openDialogs(this.renderRoot);
  }

  private close() {
    this.dispatchEvent(new CustomEvent('close'));
  }

  /** Converts the source; then the datasource step. */
  private async prepare(source: Record<string, unknown>) {
    this.busy = true;
    this.error = '';
    try {
      const p = await post<Prepared>('/api/import', source);
      // Pre-pick: the same id, else the only datasource of the needed type.
      const choice: Record<string, string> = {};
      for (const n of p.datasources) {
        const same = this.datasources.find((d) => d.id === n.key);
        const ofType = n.type ? this.datasources.filter((d) => d.type === n.type) : [];
        const pick = same ?? (ofType.length === 1 ? ofType[0] : undefined);
        if (pick) choice[n.key] = pick.id;
      }
      this.choice = choice;
      this.prepared = p;
    } catch (err) {
      this.error = message(err);
    } finally {
      this.busy = false;
    }
  }

  private async readFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    let json: unknown;
    try {
      json = JSON.parse(await file.text()) as unknown;
    } catch {
      this.error = 'That file is not JSON';
      return;
    }
    await this.prepare({ json });
  }

  private async create(e: Event) {
    e.preventDefault();
    const p = this.prepared;
    if (!p) return;
    const form = new FormData(e.target as HTMLFormElement);
    this.busy = true;
    this.error = '';
    try {
      const { dashboard } = await post<Prepared>('/api/import', { ...p.source, datasources: this.choice });
      const title = String(form.get('title')).trim() || dashboard.title;
      let uid = dashboard.uid;
      // The file's own uid when free, else a new one.
      for (let attempt = 0; ; attempt++) {
        try {
          await request('PUT', `/tessera/dashboards/${encodeURIComponent(uid)}`, { dashboard: { ...dashboard, uid, title }, expectedVersion: 0, message: `Imported (${KIND_LABEL[p.kind]})` });
          break;
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 409) || attempt > 2) throw err;
          uid = newUid(title);
        }
      }
      const folder = String(form.get('folder') ?? '');
      if (folder) await request('PUT', `/api/dashboards/${encodeURIComponent(uid)}/folder`, { folderId: folder });
      this.dispatchEvent(new CustomEvent('imported', { detail: { uid } }));
    } catch (err) {
      this.error = message(err);
    } finally {
      this.busy = false;
    }
  }

  private renderSource(): TemplateResult {
    const tab = (t: Tab, label: string) => html`<button type="button" role="tab" aria-selected=${this.tab === t ? 'true' : 'false'}
      aria-pressed=${this.tab === t ? 'true' : 'false'} @click=${() => { this.tab = t; this.error = ''; }}>${label}</button>`;
    let body: TemplateResult;
    if (this.tab === 'template') {
      body = this.templates
        ? html`<div class="templates" role="list">${this.templates.map((t) => html`<button type="button" role="listitem" class="template" ?disabled=${this.busy}
            @click=${() => this.prepare({ template: t.id })}>
            <strong>${t.title}</strong><span>${t.description}</span>
            <span>${t.panels} panels · needs ${t.datasources.map((d) => d.type ?? d.label).join(', ')}</span>
          </button>`)}</div>`
        : html`<p class="muted">Loading…</p>`;
    } else if (this.tab === 'file') {
      body = html`<label>A dashboard file (.json), exported from Tessera or Grafana
        <input type="file" accept="application/json,.json" @change=${this.readFile} ?disabled=${this.busy} /></label>`;
    } else {
      body = html`<form @submit=${(e: Event) => {
          e.preventDefault();
          const v = Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>;
          const id = grafanaId(v.id ?? '');
          if (!id) {
            this.error = 'Enter a dashboard id, like 1860, or its grafana.com address';
            return;
          }
          void this.prepare({ grafanaId: id, ...(v.revision && { revision: Number(v.revision) }) });
        }}>
        <label>Dashboard id or address <small>From grafana.com/grafana/dashboards, e.g. 1860 for Node Exporter Full</small>
          <input name="id" required autocomplete="off" placeholder="1860" /></label>
        <label>Revision <small>Optional; the latest when empty</small><input name="revision" type="number" min="1" /></label>
        <div class="actions"><button class="primary" ?disabled=${this.busy}>${this.busy ? 'Downloading…' : 'Load'}</button></div>
      </form>`;
    }
    return html`<h2>Import a dashboard</h2>
      <div class="tabs" role="tablist">${tab('template', 'Templates')}${tab('file', 'File')}${tab('grafana', 'Grafana.com')}</div>
      ${body}
      <p class="error" role="alert">${this.error || nothing}</p>
      <div class="actions"><button type="button" @click=${() => this.close()}>Cancel</button></div>`;
  }

  private renderMapping(p: Prepared): TemplateResult {
    const missing = p.datasources.filter((n) => !this.choice[n.key]);
    return html`<h2>${KIND_LABEL[p.kind]}: ${p.dashboard.title}</h2>
      <form @submit=${this.create}>
        <p class="summary">${p.dashboard.panels.length} panels.${p.datasources.length ? ' Choose the datasource for each it uses.' : ''}</p>
        <label>Title<input name="title" maxlength="200" .value=${p.dashboard.title} /></label>
        <label>Folder<select name="folder">
          <option value="">General</option>
          ${this.folders.map((f) => html`<option value=${f.id}>${f.title}</option>`)}
        </select></label>
        ${p.datasources.map((n) => {
          const options = this.datasources.filter((d) => !n.type || d.type === n.type);
          return html`<label class="need">${n.label}${n.type ? html` <small>${n.type}</small>` : nothing}
            ${options.length
              ? html`<select aria-label=${`Datasource for ${n.label}`} @change=${(e: Event) => (this.choice = { ...this.choice, [n.key]: (e.target as HTMLSelectElement).value })}>
                  <option value="" ?selected=${!this.choice[n.key]}>Choose…</option>
                  ${options.map((d) => html`<option value=${d.id} ?selected=${this.choice[n.key] === d.id}>${d.name} (${d.type} · ${d.id})</option>`)}
                </select>`
              : html`<small>No ${n.type ?? ''} datasource yet. An admin adds one under Datasources, then import again.</small>`}
          </label>`;
        })}
        ${p.warnings.length
          ? html`<details><summary>${p.warnings.length} ${p.warnings.length === 1 ? 'thing' : 'things'} could not be carried over</summary>
              <ul>${p.warnings.map((w) => html`<li>${w}</li>`)}</ul></details>`
          : nothing}
        <p class="error" role="alert">${this.error || nothing}</p>
        <div class="actions">
          <button type="button" @click=${() => { this.prepared = undefined; this.error = ''; }}>Back</button>
          <button class="primary" ?disabled=${this.busy || missing.length > 0}>Create dashboard</button>
        </div>
      </form>`;
  }

  override render() {
    return html`<dialog aria-label="Import a dashboard" @close=${() => this.close()}>
      ${this.prepared ? this.renderMapping(this.prepared) : this.renderSource()}
    </dialog>`;
  }
}

if (!customElements.get('tessera-import-dialog')) customElements.define('tessera-import-dialog', TesseraImportDialog);

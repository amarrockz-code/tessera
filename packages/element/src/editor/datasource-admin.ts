import { LitElement, css, html, nothing } from 'lit';
import { controlStyles, resolveMode, themeStyles } from '../theme.js';
import { forgetDatasources, getJson, message, request, type DatasourceInfo, type DatasourceList, type PluginInfo } from './api.js';

type Schema = Record<string, unknown>;

interface Form {
  isNew: boolean;
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown>;
  /** Only the secrets being changed: text sets one, null clears it. */
  secrets: Record<string, string | null>;
}

type Status = { kind: 'ok' | 'error' | 'info'; text: string } | null;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
const human = (name: string) => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Datasource admin (needs datasource.manage): list, add and edit datasources with a form built from
 * each plugin's configSchema, and test a connection before saving. Secrets are write-only: the
 * server says which are set, never their values. Datasources set in server config are listed
 * read-only. Fires `change` after a save or delete, and `close`.
 *
 * With `inline` it is a block in the page instead of a modal (a host's Datasources page): no Close
 * button, and it applies the theme itself (from `theme`, else the page's), as <tessera-dashboard> does.
 */
export class TesseraDatasourceAdmin extends LitElement {
  static override properties = {
    api: { type: String },
    inline: { type: Boolean, reflect: true },
    theme: { type: String },
    list: { state: true },
    form: { state: true },
    status: { state: true },
    busy: { state: true },
  };

  declare api: string;
  declare inline: boolean;
  declare theme: string | undefined;
  declare list: DatasourceList | null;
  declare form: Form | null;
  declare status: Status;
  declare busy: boolean;
  private saved = '';
  private themeObserver?: MutationObserver;
  private readonly onThemeChange = () => {
    this.dataset.mode = resolveMode(this.theme);
  };

  constructor() {
    super();
    this.api = '';
    this.inline = false;
    this.list = null;
    this.form = null;
    this.status = null;
    this.busy = false;
  }

  static override styles = [themeStyles, controlStyles, css`
    :host { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(10, 14, 22, 0.35); }
    :host([inline]) { position: static; z-index: auto; display: block; padding: 0; background: none; }
    :host([inline]) .dialog { width: 100%; max-height: none; }
    .dialog {
      display: flex; flex-direction: column; width: min(960px, 100%); max-height: 100%; overflow: hidden;
      background: var(--tsr-panel-bg); color: var(--tsr-text); border-radius: var(--tsr-radius); box-shadow: var(--tsr-panel-shadow);
      font-family: var(--tsr-font); font-size: 14px;
    }
    header { display: flex; align-items: center; gap: 10px; padding: 14px 18px; }
    header h3 { margin: 0; flex: 1; font-size: 16px; }
    .body { display: grid; grid-template-columns: 260px 1fr; gap: 18px; overflow: auto; padding: 4px 18px 18px; }
    @media (max-width: 640px) { .body { grid-template-columns: 1fr; } }
    ol { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 8px; }
    li { padding: 8px 10px; border-radius: var(--tsr-control-radius); box-shadow: var(--tsr-raised-shadow); cursor: pointer; display: grid; gap: 2px; }
    li[aria-current='true'] { box-shadow: var(--tsr-inset-shadow); }
    li .meta, .hint { font-size: 12px; color: var(--tsr-text-muted); }
    .form { display: grid; gap: 12px; align-content: start; padding: 14px; border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow); }
    .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 12px; align-items: end; }
    label.f { display: grid; gap: 4px; font-size: 12px; color: var(--tsr-text-muted); }
    label.check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
    input:not([type='checkbox']), select { width: 100%; box-sizing: border-box; }
    .req { color: var(--tsr-critical); }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    .actions .spacer { flex: 1; }
    .status { font-size: 13px; padding: 8px 12px; border-radius: var(--tsr-control-radius); box-shadow: var(--tsr-raised-shadow); }
    .status.ok { color: var(--tsr-good); }
    .status.error { color: var(--tsr-critical); }
    h4 { margin: 4px 0 0; font-size: 13px; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    if (this.inline) {
      this.onThemeChange();
      this.themeObserver = new MutationObserver(this.onThemeChange);
      for (const el of [document.documentElement, document.body]) {
        this.themeObserver.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
      }
    }
    void this.load();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.themeObserver?.disconnect();
  }

  override firstUpdated() {
    if (!this.inline) this.renderRoot.querySelector<HTMLElement>('.dialog')?.focus();
  }

  private async load(selectId?: string) {
    try {
      forgetDatasources();
      this.list = await getJson<DatasourceList>(`${this.api}/datasources`);
      const ds = this.list.datasources.find((d) => d.id === (selectId ?? this.form?.id));
      if (ds) this.edit(ds);
    } catch (err) {
      this.status = { kind: 'error', text: `Could not load datasources: ${message(err)}` };
    }
  }

  private plugin(type: string | undefined): PluginInfo | undefined {
    return this.list?.plugins.find((p) => p.type === type);
  }

  private dirty() {
    return !!this.form && JSON.stringify(this.form) !== this.saved;
  }

  private confirmLeave() {
    return !this.dirty() || window.confirm('Discard the changes to this datasource?');
  }

  private setForm(form: Form) {
    this.form = form;
    this.saved = JSON.stringify(form);
    this.status = null;
  }

  private edit(ds: DatasourceInfo) {
    this.setForm({ isNew: false, id: ds.id, name: ds.name, type: ds.type, config: { ...(ds.config ?? {}) }, secrets: {} });
  }

  private addNew() {
    if (!this.confirmLeave()) return;
    const type = this.list?.plugins[0]?.type ?? '';
    this.setForm({ isNew: true, id: '', name: '', type, config: {}, secrets: {} });
    this.saved = ''; // a new one is unsaved from the start
  }

  private stored(): DatasourceInfo | undefined {
    return this.form && !this.form.isNew ? this.list?.datasources.find((d) => d.id === this.form!.id) : undefined;
  }

  private setConfig(key: string, v: unknown) {
    const config = { ...this.form!.config };
    if (v === undefined || v === '') delete config[key];
    else config[key] = v;
    this.form = { ...this.form!, config };
  }

  private setSecret(key: string, v: string | null | undefined) {
    const secrets = { ...this.form!.secrets };
    if (v === undefined) delete secrets[key];
    else secrets[key] = v;
    this.form = { ...this.form!, secrets };
  }

  /** The first missing required field, or an invalid id. */
  private problem(): string {
    const f = this.form!;
    if (!f.name.trim()) return 'The datasource needs a name';
    if (!ID_RE.test(f.id)) return 'The id must be 1-64 letters, digits, _ or -';
    if (f.isNew && this.list?.datasources.some((d) => d.id === f.id)) return `A datasource with id "${f.id}" exists`;
    const p = this.plugin(f.type);
    if (!p) return 'Pick a type';
    const setBefore = new Set(this.stored()?.secretFields ?? []);
    for (const key of (p.configSchema.required ?? []) as string[]) {
      const has = p.secretFields.includes(key)
        ? typeof f.secrets[key] === 'string' ? f.secrets[key] !== '' : f.secrets[key] !== null && setBefore.has(key)
        : f.config[key] !== undefined && f.config[key] !== '';
      if (!has) return `${human(key)} is required`;
    }
    return '';
  }

  private body() {
    const f = this.form!;
    // Empty secret inputs mean "keep"; only typed values and explicit clears are sent.
    const secrets = Object.fromEntries(Object.entries(f.secrets).filter(([, v]) => v !== ''));
    return { name: f.name.trim(), type: f.type, config: f.config, secrets };
  }

  private async test() {
    const f = this.form!;
    this.busy = true;
    this.status = { kind: 'info', text: 'Testing…' };
    try {
      const fixed = this.stored()?.source === 'config';
      const r = await request<{ ok: boolean; message: string }>(`${this.api}/datasources/test`, {
        method: 'POST',
        body: fixed ? { id: f.id } : { ...this.body(), ...(f.isNew ? {} : { id: f.id }) },
      });
      this.status = { kind: r.ok ? 'ok' : 'error', text: r.message };
    } catch (err) {
      this.status = { kind: 'error', text: message(err) };
    } finally {
      this.busy = false;
    }
  }

  private async save() {
    const problem = this.problem();
    if (problem) {
      this.status = { kind: 'error', text: problem };
      return;
    }
    const f = this.form!;
    this.busy = true;
    try {
      await request(`${this.api}/datasources/${encodeURIComponent(f.id)}`, { method: 'PUT', body: this.body() });
      this.dispatchEvent(new CustomEvent('change'));
      await this.load(f.id);
      this.status = { kind: 'ok', text: 'Saved' };
    } catch (err) {
      this.status = { kind: 'error', text: `Not saved: ${message(err)}` };
    } finally {
      this.busy = false;
    }
  }

  private async deleteDatasource() {
    const f = this.form!;
    if (!window.confirm(`Delete the datasource "${f.name}"? Dashboards cannot use it afterwards.`)) return;
    this.busy = true;
    try {
      await request(`${this.api}/datasources/${encodeURIComponent(f.id)}`, { method: 'DELETE' });
      this.form = null;
      this.dispatchEvent(new CustomEvent('change'));
      await this.load();
      this.status = { kind: 'ok', text: `Deleted ${f.name}` };
    } catch (err) {
      const used = (err as { body?: { dashboards?: string[] } }).body?.dashboards;
      this.status = { kind: 'error', text: used ? `Still used by: ${used.join(', ')}. Change those panels first.` : message(err) };
    } finally {
      this.busy = false;
    }
  }

  private close() {
    if (!this.confirmLeave()) return;
    this.dispatchEvent(new CustomEvent('close'));
  }

  private renderField(key: string, s: Schema, required: boolean, readonly: boolean) {
    const f = this.form!;
    const p = this.plugin(f.type)!;
    const title = typeof s.title === 'string' ? s.title : human(key);
    const label = html`<span>${title}${required ? html`<span class="req" aria-hidden="true"> *</span>` : nothing}</span>`;
    const help = typeof s.description === 'string' ? s.description : '';
    if (p.secretFields.includes(key)) {
      const isSet = (this.stored()?.secretFields ?? []).includes(key);
      const change = f.secrets[key];
      return html`<label class="f">${label}
        <input type="password" autocomplete="new-password" ?disabled=${readonly || change === null}
          placeholder=${change === null ? 'Will be cleared' : isSet ? 'Set. Type to replace' : help || 'Not set'}
          .value=${typeof change === 'string' ? change : ''}
          @input=${(e: Event) => this.setSecret(key, (e.target as HTMLInputElement).value || undefined)} />
        ${isSet && !required && !readonly
          ? html`<label class="check"><input type="checkbox" .checked=${change === null}
              @change=${(e: Event) => this.setSecret(key, (e.target as HTMLInputElement).checked ? null : undefined)} />Clear it</label>`
          : nothing}
      </label>`;
    }
    const value = f.config[key];
    if (s.type === 'boolean') {
      return html`<label class="check"><input type="checkbox" ?disabled=${readonly} .checked=${value === true}
        @change=${(e: Event) => this.setConfig(key, (e.target as HTMLInputElement).checked || undefined)} />${title}</label>`;
    }
    if (s.type === 'integer' || s.type === 'number') {
      return html`<label class="f">${label}
        <input type="number" ?disabled=${readonly} step=${s.type === 'integer' ? '1' : 'any'} min=${s.minimum ?? nothing} max=${s.maximum ?? nothing}
          placeholder=${s.default === undefined ? '' : String(s.default)} .value=${value === undefined ? '' : String(value)}
          @input=${(e: Event) => {
            const raw = (e.target as HTMLInputElement).value;
            this.setConfig(key, raw === '' ? undefined : Number(raw));
          }} /></label>`;
    }
    if (Array.isArray(s.enum)) {
      return html`<label class="f">${label}
        <select ?disabled=${readonly} @change=${(e: Event) => this.setConfig(key, (e.target as HTMLSelectElement).value || undefined)}>
          <option value="">(default)</option>
          ${(s.enum as unknown[]).map((o) => html`<option value=${String(o)} ?selected=${value === o}>${String(o)}</option>`)}
        </select></label>`;
    }
    return html`<label class="f">${label}
      <input ?disabled=${readonly} placeholder=${help} spellcheck="false" .value=${typeof value === 'string' ? value : ''}
        @input=${(e: Event) => this.setConfig(key, (e.target as HTMLInputElement).value)} /></label>`;
  }

  private renderForm() {
    const f = this.form!;
    const p = this.plugin(f.type);
    const fixed = this.stored()?.source === 'config';
    const readonly = fixed || !this.list?.canManage;
    const props = (p?.configSchema.properties ?? {}) as Record<string, Schema>;
    const required = (p?.configSchema.required ?? []) as string[];
    const keys = Object.keys(props);
    const secrets = keys.filter((k) => p!.secretFields.includes(k));
    const plain = keys.filter((k) => !p!.secretFields.includes(k));
    return html`<div class="form">
      ${fixed ? html`<span class="hint">Set in server config: it can be tested here, not changed.</span>` : nothing}
      <div class="row">
        <label class="f"><span>Name<span class="req" aria-hidden="true"> *</span></span>
          <input ?disabled=${readonly} .value=${f.name} @input=${(e: Event) => {
            const name = (e.target as HTMLInputElement).value;
            // A new datasource's id follows its name until the id is edited.
            const followId = f.isNew && (f.id === '' || f.id === slug(f.name));
            this.form = { ...f, name, ...(followId ? { id: slug(name) } : {}) };
          }} /></label>
        <label class="f">Id (panels refer to it)
          <input ?disabled=${!f.isNew} spellcheck="false" .value=${f.id} @input=${(e: Event) => (this.form = { ...f, id: (e.target as HTMLInputElement).value.trim() })} /></label>
        <label class="f">Type
          <select ?disabled=${!f.isNew} @change=${(e: Event) => (this.form = { ...f, type: (e.target as HTMLSelectElement).value, config: {}, secrets: {} })}>
            ${f.type && !p ? html`<option selected>${f.type} (not installed)</option>` : nothing}
            ${(this.list?.plugins ?? []).map((x) => html`<option value=${x.type} ?selected=${x.type === f.type}>${x.type}</option>`)}
          </select></label>
      </div>
      ${p
        ? html`<div class="row">${plain.map((k) => this.renderField(k, props[k]!, required.includes(k), readonly))}</div>
            ${secrets.length
              ? html`<h4>Secrets</h4>
                  <span class="hint">Stored encrypted and never shown again. Leave a field empty to keep its value.</span>
                  <div class="row">${secrets.map((k) => this.renderField(k, props[k]!, required.includes(k), readonly))}</div>`
              : nothing}`
        : nothing}
      ${this.status ? html`<div class="status ${this.status.kind}" role=${this.status.kind === 'error' ? 'alert' : 'status'}>${this.status.text}</div>` : nothing}
      <div class="actions">
        <button ?disabled=${this.busy || !p} @click=${() => this.test()}>Test connection</button>
        <span class="spacer"></span>
        ${!readonly && !f.isNew ? html`<button ?disabled=${this.busy} @click=${() => this.deleteDatasource()}>Delete</button>` : nothing}
        ${!readonly ? html`<button class="primary" ?disabled=${this.busy || !this.dirty()} @click=${() => this.save()}>${f.isNew ? 'Create' : 'Save'}</button>` : nothing}
      </div>
    </div>`;
  }

  override render() {
    const list = this.list;
    const header = html`<header><h3>Datasources</h3>${this.inline ? nothing : html`<button @click=${() => this.close()}>Close</button>`}</header>`;
    return html`<div class="dialog" role=${this.inline ? 'region' : 'dialog'} aria-modal=${this.inline ? nothing : 'true'} aria-label="Datasources" tabindex="-1"
      @keydown=${(e: KeyboardEvent) => !this.inline && e.key === 'Escape' && this.close()}>
      ${header}
      <div class="body">
        <div>
          <ol>
            ${(list?.datasources ?? []).map(
              (d) => html`<li aria-current=${this.form?.id === d.id && !this.form.isNew ? 'true' : 'false'}
                @click=${() => this.form?.id !== d.id && this.confirmLeave() && this.edit(d)}>
                <strong>${d.name}</strong>
                <span class="meta">${d.type} · ${d.id}${d.source === 'config' ? ' · server config' : ''}</span>
              </li>`,
            )}
          </ol>
          ${list?.canManage ? html`<button @click=${() => this.addNew()}>Add datasource</button>` : nothing}
          ${list && !list.canManage ? html`<p class="hint">Datasources are fixed in server config here.</p>` : nothing}
        </div>
        ${this.form ? this.renderForm() : html`<p class="hint">${list ? 'Pick a datasource, or add one.' : 'Loading…'}</p>`}
      </div>
      ${!this.form && this.status ? html`<div class="status ${this.status.kind}" style="margin: 0 18px 18px">${this.status.text}</div>` : nothing}
    </div>`;
  }
}

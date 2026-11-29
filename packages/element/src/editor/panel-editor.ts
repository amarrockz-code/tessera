import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import type { Panel, Target, VariableDef } from '@tesserajs/core';
import { PANEL_TYPES } from '@tesserajs/viz';
import type { PanelQueryMode } from '../panel.js';
import { controlStyles } from '../theme.js';
import type { SqlTable } from './sql-complete.js';

interface DatasourceInfo {
  id: string;
  type: string;
  name: string;
}
interface PluginInfo {
  type: string;
  querySchema: Record<string, unknown>;
}

type OptionField = [key: string, label: string, kind: 'bool' | 'text' | 'number' | 'color'];
const COLOR = ['', 'palette-1', 'palette-2', 'palette-3', 'palette-4', 'palette-5', 'palette-6', 'palette-7', 'palette-8', 'good', 'warning', 'critical'];

/** The display options each built-in panel type reads; anything else goes in the JSON box. */
const OPTION_FIELDS: Record<string, OptionField[]> = {
  timeseries: [['smooth', 'Smooth lines', 'bool'], ['area', 'Fill area', 'bool']],
  bar: [['horizontal', 'Horizontal', 'bool'], ['stacked', 'Stacked', 'bool']],
  pie: [['donut', 'Donut', 'bool']],
  stat: [['unit', 'Unit', 'text'], ['decimals', 'Decimals', 'number'], ['color', 'Colour', 'color']],
  gauge: [['min', 'Min', 'number'], ['max', 'Max', 'number'], ['unit', 'Unit', 'text'], ['decimals', 'Decimals', 'number'], ['color', 'Colour', 'color']],
  heatmap: [['color', 'Colour', 'color'], ['unit', 'Unit', 'text']],
  table: [],
};

/** Datasource lists and table names, fetched once per page. */
const cache = new Map<string, Promise<unknown>>();
function getJson<T>(url: string): Promise<T> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url, { credentials: 'same-origin' }).then(async (r) => {
      const body = (await r.json()) as { error?: string };
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      return body;
    });
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p as Promise<T>;
}

const queryOf = (p: Pick<Panel, 'datasource' | 'targets'> | undefined) => JSON.stringify([p?.datasource, p?.targets]);
const nextRefId = (targets: Target[]) => {
  for (let i = 0; ; i++) {
    const id = i < 26 ? String.fromCharCode(65 + i) : `Q${i}`;
    if (!targets.some((t) => t.refId === id)) return id;
  }
};

/**
 * Edits one panel in a dialog with a live preview. Display changes redraw at once; queries run
 * on Run (or Ctrl+Enter) through /query/adhoc. Fires `apply` with the panel, or `cancel`.
 */
export class TesseraPanelEditor extends LitElement {
  static override properties = {
    api: { type: String },
    dashboardUid: { type: String },
    panel: { attribute: false },
    saved: { attribute: false },
    variables: { attribute: false },
    timeFrom: { type: String },
    timeTo: { type: String },
    vars: { attribute: false },
    canPreview: { type: Boolean },
    themeVersion: { type: Number },
    isNew: { type: Boolean },
    draft: { state: true },
    ran: { state: true },
    tab: { state: true },
    datasources: { state: true },
    plugins: { state: true },
    tables: { state: true },
    loadError: { state: true },
    optionsError: { state: true },
  };

  declare api: string;
  declare dashboardUid: string;
  /** The panel being edited, as it is in the working copy. */
  declare panel: Panel;
  /** The same panel as last saved, if it was; an unchanged query then previews as saved. */
  declare saved: Panel | undefined;
  declare variables: VariableDef[];
  declare timeFrom: string;
  declare timeTo: string;
  declare vars: Record<string, unknown>;
  declare canPreview: boolean;
  declare themeVersion: number;
  declare isNew: boolean;
  declare draft: Panel;
  /** The query the preview last ran. */
  declare ran: Pick<Panel, 'datasource' | 'targets'>;
  declare tab: 'query' | 'display';
  declare datasources: DatasourceInfo[];
  declare plugins: PluginInfo[];
  declare tables: SqlTable[];
  declare loadError: string;
  declare optionsError: string;
  private runCount = 0;

  constructor() {
    super();
    this.api = '';
    this.dashboardUid = '';
    this.variables = [];
    this.vars = {};
    this.canPreview = false;
    this.themeVersion = 0;
    this.isNew = false;
    this.tab = 'query';
    this.datasources = [];
    this.plugins = [];
    this.tables = [];
    this.loadError = '';
    this.optionsError = '';
  }

  static override styles = [controlStyles, css`
    :host { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(10, 14, 22, 0.35); }
    .dialog {
      display: flex; flex-direction: column; width: min(1100px, 100%); max-height: 100%; overflow: hidden;
      background: var(--tsr-bg); color: var(--tsr-text); border-radius: var(--tsr-radius); box-shadow: var(--tsr-panel-shadow);
      font-family: var(--tsr-font); font-size: 14px;
    }
    header { display: flex; align-items: center; gap: 10px; padding: 14px 18px; }
    header h3 { margin: 0; flex: 1; font-size: 16px; }
    .scroll { overflow: auto; padding: 4px 18px 18px; display: grid; gap: 16px; }
    .preview { height: 280px; display: flex; padding: 4px; }
    .preview tessera-panel { flex: 1; }
    .tabs { display: flex; gap: 8px; align-items: center; }
    .spacer { flex: 1; }
    .hint { font-size: 12px; color: var(--tsr-text-muted); }
    .card { padding: 14px; border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow); display: grid; gap: 10px; }
    .card-head { display: flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; }
    label.f { display: grid; gap: 4px; font-size: 12px; color: var(--tsr-text-muted); }
    label.check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
    .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; align-items: end; }
    input:not([type='checkbox']), select { width: 100%; box-sizing: border-box; }
    textarea { width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
    .err { font-size: 12px; color: var(--tsr-critical); }
    button.icon { padding: 4px 10px; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void this.loadDatasources();
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has('panel') && this.panel) {
      this.draft = structuredClone(this.panel);
      this.ran = { datasource: this.draft.datasource, targets: this.draft.targets };
    }
  }

  override firstUpdated() {
    this.renderRoot.querySelector<HTMLElement>('.dialog')?.focus();
  }

  private async loadDatasources() {
    try {
      const body = await getJson<{ datasources: DatasourceInfo[]; plugins: PluginInfo[] }>(`${this.api}/datasources`);
      this.datasources = body.datasources;
      this.plugins = body.plugins;
      if (!this.draft.datasource && body.datasources[0]) this.setQuery({ datasource: body.datasources[0].id }, true);
      void this.loadTables();
    } catch (err) {
      this.loadError = `Could not load datasources: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private plugin(): PluginInfo | undefined {
    const ds = this.datasources.find((d) => d.id === this.draft.datasource);
    return this.plugins.find((p) => p.type === ds?.type);
  }

  /** Table names for SQL autocomplete; needs query.adhoc, and is skipped quietly if missing. */
  private async loadTables() {
    const id = this.draft.datasource;
    this.tables = [];
    if (!id || !this.canPreview || !JSON.stringify(this.plugin()?.querySchema ?? {}).includes('"sql"')) return;
    try {
      const { tables } = await getJson<{ tables: SqlTable[] }>(`${this.api}/datasources/${encodeURIComponent(id)}/schema`);
      if (this.draft.datasource === id) this.tables = tables;
    } catch {
      // Autocomplete then offers keywords and variables only.
    }
  }

  private setQuery(part: Partial<Pick<Panel, 'datasource' | 'targets'>>, run = false) {
    this.draft = { ...this.draft, ...part };
    if (run) this.run();
  }

  private setDisplay(part: Partial<Panel>) {
    this.draft = { ...this.draft, ...part };
  }

  private setOption(key: string, value: unknown) {
    const options = { ...(this.draft.options ?? {}) };
    if (value === undefined || value === '') delete options[key];
    else options[key] = value;
    this.setDisplay({ options });
  }

  private changeDatasource(id: string) {
    const before = this.plugin()?.type;
    this.draft = { ...this.draft, datasource: id };
    // Another plugin type has other query fields: keep the queries' ids only.
    if (this.plugin()?.type !== before) this.draft = { ...this.draft, targets: this.draft.targets.map((t) => ({ refId: t.refId })) };
    void this.loadTables();
  }

  private run() {
    this.runCount += 1;
    this.ran = { datasource: this.draft.datasource, targets: structuredClone(this.draft.targets) };
  }

  private changed() {
    return JSON.stringify(this.draft) !== JSON.stringify(this.panel);
  }

  private cancel() {
    if (this.changed() && !window.confirm('Discard the changes to this panel?')) return;
    this.dispatchEvent(new CustomEvent('cancel'));
  }

  private apply() {
    const d = this.draft;
    if (!d.title.trim()) {
      this.tab = 'display';
      this.optionsError = 'The panel needs a title';
      return;
    }
    this.dispatchEvent(new CustomEvent('apply', { detail: { ...d, title: d.title.trim() } }));
  }

  private previewMode(): PanelQueryMode {
    if (this.saved && queryOf(this.saved) === queryOf(this.ran)) return 'saved';
    return this.canPreview ? 'adhoc' : 'blocked';
  }

  private renderQuery() {
    const plugin = this.plugin();
    const targets = this.draft.targets;
    const varNames = this.variables.map((v) => v.name);
    return html`
      <div class="row">
        <label class="f">Datasource
          <select @change=${(e: Event) => this.changeDatasource((e.target as HTMLSelectElement).value)}>
            ${this.draft.datasource && !this.datasources.some((d) => d.id === this.draft.datasource)
              ? html`<option selected value=${this.draft.datasource}>${this.draft.datasource} (unknown)</option>`
              : nothing}
            ${this.datasources.map((d) => html`<option value=${d.id} ?selected=${d.id === this.draft.datasource}>${d.name} (${d.type})</option>`)}
          </select>
        </label>
      </div>
      ${targets.map(
        (t, i) => html`<div class="card">
          <div class="card-head">
            <span class="spacer">Query ${t.refId}</span>
            ${targets.length > 1
              ? html`<button class="icon" title="Remove query ${t.refId}" @click=${() => this.setQuery({ targets: targets.filter((_, j) => j !== i) })}>Remove</button>`
              : nothing}
          </div>
          <tessera-query-form
            .schema=${plugin?.querySchema ?? {}}
            .value=${t}
            .tables=${this.tables}
            .variables=${varNames}
            @value-change=${(e: CustomEvent<Target>) => this.setQuery({ targets: targets.map((x, j) => (j === i ? e.detail : x)) })}
          ></tessera-query-form>
        </div>`,
      )}
      <div>
        <button @click=${() => this.setQuery({ targets: [...targets, { refId: nextRefId(targets) }] })} ?disabled=${targets.length >= 10}>Add query</button>
      </div>
    `;
  }

  private renderDisplay() {
    const d = this.draft;
    const opts = d.options ?? {};
    const fields = OPTION_FIELDS[d.type] ?? [];
    return html`
      <div class="row">
        <label class="f">Title
          <input .value=${d.title} @input=${(e: Event) => this.setDisplay({ title: (e.target as HTMLInputElement).value })} />
        </label>
        <label class="f">Visualization
          <select @change=${(e: Event) => this.setDisplay({ type: (e.target as HTMLSelectElement).value })}>
            ${PANEL_TYPES.map((t) => html`<option value=${t} ?selected=${t === d.type}>${t}</option>`)}
          </select>
        </label>
        ${fields.map(([key, label, kind]) => {
          const v = opts[key];
          if (kind === 'bool') {
            return html`<label class="check"><input type="checkbox" .checked=${v === true || (key === 'donut' && v === undefined)}
              @change=${(e: Event) => this.setOption(key, (e.target as HTMLInputElement).checked)} />${label}</label>`;
          }
          if (kind === 'color') {
            return html`<label class="f">${label}
              <select @change=${(e: Event) => this.setOption(key, (e.target as HTMLSelectElement).value)}>
                ${COLOR.map((c) => html`<option value=${c} ?selected=${(v ?? '') === c}>${c || '(default)'}</option>`)}
              </select></label>`;
          }
          return html`<label class="f">${label}
            <input type=${kind === 'number' ? 'number' : 'text'} .value=${v === undefined ? '' : String(v)}
              @input=${(e: Event) => {
                const raw = (e.target as HTMLInputElement).value;
                this.setOption(key, kind === 'number' ? (raw === '' ? undefined : Number(raw)) : raw);
              }} /></label>`;
        })}
      </div>
      <label class="f">All options (JSON)
        <textarea spellcheck="false" .value=${JSON.stringify(opts, null, 2)}
          @change=${(e: Event) => {
            try {
              const parsed: unknown = JSON.parse((e.target as HTMLTextAreaElement).value || '{}');
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Options must be a JSON object');
              this.optionsError = '';
              this.setDisplay({ options: parsed as Record<string, unknown> });
            } catch (err) {
              this.optionsError = err instanceof Error ? err.message : String(err);
            }
          }}></textarea>
      </label>
      ${this.optionsError ? html`<span class="err" role="alert">${this.optionsError}</span>` : nothing}
    `;
  }

  override render() {
    if (!this.draft) return nothing;
    const mode = this.previewMode();
    const preview: Panel = { ...this.draft, ...this.ran };
    const pending = queryOf(this.ran) !== queryOf(this.draft);
    return html`
      <div
        class="dialog"
        role="dialog"
        aria-modal="true"
        aria-label=${this.isNew ? 'New panel' : `Edit panel ${this.panel.title}`}
        tabindex="-1"
        @keydown=${(e: KeyboardEvent) => {
          if (e.defaultPrevented) return; // the SQL box already ran or closed its list
          if (e.key === 'Escape') this.cancel();
          else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') this.run();
        }}
        @run=${() => this.run()}
      >
        <header>
          <h3>${this.isNew ? 'New panel' : 'Edit panel'}</h3>
          <button @click=${() => this.cancel()}>Cancel</button>
          <button class="primary" @click=${() => this.apply()}>Apply</button>
        </header>
        <div class="scroll">
          ${this.loadError ? html`<div class="err" role="alert">${this.loadError}</div>` : nothing}
          <div class="preview">
            <tessera-panel
              .api=${this.api}
              .dashboardUid=${this.dashboardUid}
              .panel=${preview}
              .query=${mode}
              .variables=${this.variables}
              .timeFrom=${this.timeFrom}
              .timeTo=${this.timeTo}
              .vars=${this.vars}
              .themeVersion=${this.themeVersion}
              .refreshKey=${this.runCount}
            ></tessera-panel>
          </div>
          <div class="tabs">
            <button aria-pressed=${this.tab === 'query' ? 'true' : 'false'} @click=${() => (this.tab = 'query')}>Query</button>
            <button aria-pressed=${this.tab === 'display' ? 'true' : 'false'} @click=${() => (this.tab = 'display')}>Display</button>
            <span class="spacer"></span>
            <span class="hint">${pending ? 'Query changed: ' : ''}Ctrl+Enter runs</span>
            <button class=${pending ? 'primary' : ''} @click=${() => this.run()}>Run query</button>
          </div>
          ${this.tab === 'query' ? this.renderQuery() : this.renderDisplay()}
        </div>
      </div>
    `;
  }
}

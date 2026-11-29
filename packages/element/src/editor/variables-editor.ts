import { LitElement, css, html, nothing } from 'lit';
import { SCHEMA_VERSION, validateDashboard, type Target, type VariableDef } from '@tesserajs/core';
import { controlStyles } from '../theme.js';
import { getJson, message, runAdhoc, type DatasourceList } from './api.js';
import type { SqlTable } from './sql-complete.js';

type VarType = VariableDef['type'];

const TYPES: Array<[VarType, string]> = [
  ['custom', 'Custom list'],
  ['query', 'From a query'],
  ['textbox', 'Text box'],
  ['identifier', 'Column or table name'],
];

const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

/** A variable of another type keeps its name and label; the new type's required fields start empty. */
function retype(v: VariableDef, type: VarType, datasource: string): VariableDef {
  const base = { name: v.name, ...(v.label ? { label: v.label } : {}) };
  if (type === 'custom') return { ...base, type, options: v.type === 'identifier' ? v.allowed : [] };
  if (type === 'identifier') return { ...base, type, allowed: v.type === 'custom' ? v.options : [] };
  if (type === 'textbox') return { ...base, type, valueType: 'string' };
  return { ...base, type, datasource, query: {} };
}

/** Checks the list with the same rules the server applies on save; returns the first problem. */
export function checkVariables(variables: VariableDef[]): string {
  try {
    validateDashboard({ uid: 'check', title: 'check', schemaVersion: SCHEMA_VERSION, time: { from: 'now-1h', to: 'now' }, variables, panels: [] });
    return '';
  } catch (err) {
    return message(err);
  }
}

/**
 * Edits a dashboard's variables in a dialog: add, remove, reorder, and each one's type and
 * settings. Query variables preview their options through /query/adhoc. Panels refer to a
 * variable by name, so renaming one does not rewrite the queries that use it.
 * Fires `apply` with the list, or `cancel`.
 */
export class TesseraVariablesEditor extends LitElement {
  static override properties = {
    api: { type: String },
    variables: { attribute: false },
    canPreview: { type: Boolean },
    draft: { state: true },
    selected: { state: true },
    error: { state: true },
    sources: { state: true },
    tables: { state: true },
    preview: { state: true },
  };

  declare api: string;
  declare variables: VariableDef[];
  declare canPreview: boolean;
  declare draft: VariableDef[];
  declare selected: number;
  declare error: string;
  declare sources: DatasourceList | null;
  declare tables: SqlTable[];
  declare preview: { values?: string[]; error?: string; running?: boolean } | null;

  constructor() {
    super();
    this.api = '';
    this.variables = [];
    this.canPreview = false;
    this.selected = 0;
    this.error = '';
    this.sources = null;
    this.tables = [];
    this.preview = null;
  }

  static override styles = [controlStyles, css`
    :host { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 24px; background: rgba(10, 14, 22, 0.35); }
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
    li { display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-radius: var(--tsr-control-radius); box-shadow: var(--tsr-raised-shadow); cursor: pointer; }
    li[aria-current='true'] { box-shadow: var(--tsr-inset-shadow); }
    li .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
    li .type { font-size: 11px; color: var(--tsr-text-muted); }
    li button { padding: 2px 7px; font-size: 12px; }
    .form { display: grid; gap: 12px; align-content: start; padding: 14px; border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow); }
    .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 12px; align-items: end; }
    label.f { display: grid; gap: 4px; font-size: 12px; color: var(--tsr-text-muted); }
    label.check { display: flex; align-items: center; gap: 8px; font-size: 13px; }
    input:not([type='checkbox']), select { width: 100%; box-sizing: border-box; }
    textarea { width: 100%; box-sizing: border-box; min-height: 90px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; }
    .hint { font-size: 12px; color: var(--tsr-text-muted); }
    .err { font-size: 13px; color: var(--tsr-critical); }
    .values { display: flex; flex-wrap: wrap; gap: 6px; }
    .values span { padding: 2px 8px; border-radius: 999px; box-shadow: var(--tsr-raised-shadow); font-size: 12px; }
    .empty { color: var(--tsr-text-muted); font-size: 13px; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void this.loadSources();
  }

  override willUpdate() {
    this.draft ??= structuredClone(this.variables);
  }

  override firstUpdated() {
    this.renderRoot.querySelector<HTMLElement>('.dialog')?.focus();
  }

  private async loadSources() {
    try {
      this.sources = await getJson<DatasourceList>(`${this.api}/datasources`);
      void this.loadTables();
    } catch (err) {
      this.error = `Could not load datasources: ${message(err)}`;
    }
  }

  private get current(): VariableDef | undefined {
    return this.draft[this.selected];
  }

  private async loadTables() {
    const v = this.current;
    this.tables = [];
    if (v?.type !== 'query' || !this.canPreview || !v.datasource) return;
    const plugin = this.pluginOf(v.datasource);
    if (!JSON.stringify(plugin?.querySchema ?? {}).includes('"sql"')) return;
    try {
      const { tables } = await getJson<{ tables: SqlTable[] }>(`${this.api}/datasources/${encodeURIComponent(v.datasource)}/schema`);
      if (this.current === v || (this.current?.type === 'query' && this.current.datasource === v.datasource)) this.tables = tables;
    } catch {
      // Autocomplete then offers keywords only.
    }
  }

  private pluginOf(id: string) {
    const ds = this.sources?.datasources.find((d) => d.id === id);
    return this.sources?.plugins.find((p) => p.type === ds?.type);
  }

  private select(i: number) {
    this.selected = i;
    this.preview = null;
    void this.loadTables();
  }

  private setCurrent(next: VariableDef) {
    this.draft = this.draft.map((v, i) => (i === this.selected ? next : v));
    this.error = '';
  }

  private add() {
    const names = new Set(this.draft.map((v) => v.name));
    let n = 1;
    while (names.has(`var${n}`)) n++;
    this.draft = [...this.draft, { name: `var${n}`, type: 'custom', options: [] }];
    this.select(this.draft.length - 1);
  }

  private removeVar(i: number) {
    this.draft = this.draft.filter((_, j) => j !== i);
    this.select(Math.min(this.selected, this.draft.length - 1));
  }

  private move(i: number, by: number) {
    const j = i + by;
    if (j < 0 || j >= this.draft.length) return;
    const next = [...this.draft];
    [next[i], next[j]] = [next[j]!, next[i]!];
    this.draft = next;
    if (this.selected === i) this.selected = j;
    else if (this.selected === j) this.selected = i;
  }

  private async runPreview(v: Extract<VariableDef, { type: 'query' }>) {
    this.preview = { running: true };
    try {
      const frames = await runAdhoc(this.api, v.datasource, v.query);
      this.preview = { values: (frames[0]?.fields[0]?.values ?? []).filter((x) => x !== null).map(String) };
    } catch (err) {
      this.preview = { error: message(err) };
    }
  }

  private changed() {
    return JSON.stringify(this.draft) !== JSON.stringify(this.variables);
  }

  private cancel() {
    if (this.changed() && !window.confirm('Discard the changes to the variables?')) return;
    this.dispatchEvent(new CustomEvent('cancel'));
  }

  private apply() {
    const err = checkVariables(this.draft);
    if (err) {
      this.error = err;
      return;
    }
    this.dispatchEvent(new CustomEvent('apply', { detail: this.draft }));
  }

  private renderDefault(v: VariableDef, choices: string[] | null) {
    const multi = (v.type === 'custom' || v.type === 'query') && v.multi === true;
    const cur = v.default;
    if (choices && !multi) {
      return html`<label class="f">Default
        <select @change=${(e: Event) => {
          const val = (e.target as HTMLSelectElement).value;
          const { default: _d, ...rest } = v;
          this.setCurrent(val ? ({ ...rest, default: val } as VariableDef) : (rest as VariableDef));
        }}>
          <option value="" ?selected=${cur === undefined}>(the first option)</option>
          ${choices.map((o) => html`<option value=${o} ?selected=${cur === o}>${o}</option>`)}
        </select></label>`;
    }
    const text = Array.isArray(cur) ? cur.join(', ') : cur ?? '';
    return html`<label class="f">Default${multi ? ' (comma separated; empty selects all)' : ''}
      <input .value=${text} @input=${(e: Event) => {
        const raw = (e.target as HTMLInputElement).value;
        const { default: _d, ...rest } = v;
        const val = multi ? raw.split(',').map((x) => x.trim()).filter(Boolean) : raw;
        this.setCurrent((multi ? (val as string[]).length : raw !== '') ? ({ ...rest, default: val } as VariableDef) : (rest as VariableDef));
      }} /></label>`;
  }

  private renderMulti(v: VariableDef) {
    if (v.type !== 'custom' && v.type !== 'query') return nothing;
    return html`<label class="check"><input type="checkbox" .checked=${v.multi === true}
      @change=${(e: Event) => {
        const { multi: _m, default: _d, ...rest } = v;
        this.setCurrent((e.target as HTMLInputElement).checked ? ({ ...rest, multi: true } as VariableDef) : (rest as VariableDef));
      }} />Allow several values</label>`;
  }

  private renderTypeFields(v: VariableDef) {
    switch (v.type) {
      case 'custom':
        return html`<label class="f">Options (one per line)
            <textarea .value=${v.options.join('\n')} @change=${(e: Event) => this.setCurrent({ ...v, options: lines((e.target as HTMLTextAreaElement).value) })}></textarea>
          </label>
          <div class="row">${this.renderMulti(v)}${this.renderDefault(v, v.options)}</div>`;
      case 'identifier':
        return html`<label class="f">Allowed names (one per line)
            <textarea .value=${v.allowed.join('\n')} @change=${(e: Event) => this.setCurrent({ ...v, allowed: lines((e.target as HTMLTextAreaElement).value) })}></textarea>
          </label>
          <span class="hint">Queries use it as a quoted column or table name, so only these values are accepted.</span>
          <div class="row">${this.renderDefault(v, v.allowed)}</div>`;
      case 'textbox':
        return html`<div class="row">
          <label class="f">Value type
            <select @change=${(e: Event) => this.setCurrent({ ...v, valueType: (e.target as HTMLSelectElement).value as 'string' | 'number' })}>
              <option value="string" ?selected=${v.valueType === 'string'}>Text</option>
              <option value="number" ?selected=${v.valueType === 'number'}>Number</option>
            </select></label>
          ${v.valueType === 'string'
            ? html`<label class="f">Pattern (whole value must match)
                  <input .value=${v.pattern ?? ''} placeholder="e.g. [a-z0-9-]+" @input=${(e: Event) => {
                    const { pattern: _p, ...rest } = v;
                    const raw = (e.target as HTMLInputElement).value;
                    this.setCurrent(raw ? { ...rest, pattern: raw } : rest);
                  }} /></label>
                <label class="f">Max length
                  <input type="number" min="1" step="1" .value=${v.maxLength === undefined ? '' : String(v.maxLength)} placeholder="256" @input=${(e: Event) => {
                    const { maxLength: _m, ...rest } = v;
                    const raw = (e.target as HTMLInputElement).value;
                    this.setCurrent(raw ? { ...rest, maxLength: Math.max(1, Math.round(Number(raw))) } : rest);
                  }} /></label>`
            : nothing}
          ${this.renderDefault(v, null)}
        </div>`;
      case 'query': {
        const plugin = this.pluginOf(v.datasource);
        const ds = this.sources?.datasources ?? [];
        return html`<label class="f">Datasource
            <select @change=${(e: Event) => {
              this.setCurrent({ ...v, datasource: (e.target as HTMLSelectElement).value, query: {} });
              this.preview = null;
              void this.loadTables();
            }}>
              ${v.datasource && !ds.some((d) => d.id === v.datasource) ? html`<option selected value=${v.datasource}>${v.datasource} (unknown)</option>` : nothing}
              ${ds.map((d) => html`<option value=${d.id} ?selected=${d.id === v.datasource}>${d.name} (${d.type})</option>`)}
            </select></label>
          <tessera-query-form
            .schema=${plugin?.querySchema ?? {}}
            .value=${{ refId: 'A', ...v.query } as Target}
            .tables=${this.tables}
            .variables=${[]}
            @value-change=${(e: CustomEvent<Target>) => {
              const { refId: _r, ...query } = e.detail;
              this.setCurrent({ ...v, query });
            }}
            @run=${() => this.canPreview && this.runPreview(v)}
          ></tessera-query-form>
          <span class="hint">The first column of the first result gives the options. Query variables cannot use other variables.</span>
          <div class="row">
            ${this.renderMulti(v)}${this.renderDefault(v, null)}
            ${this.canPreview ? html`<button @click=${() => this.runPreview(v)} ?disabled=${!v.datasource}>Preview options</button>` : nothing}
          </div>
          ${this.preview?.running ? html`<span class="hint">Running…</span>` : nothing}
          ${this.preview?.error ? html`<span class="err">${this.preview.error}</span>` : nothing}
          ${this.preview?.values
            ? html`<div class="values" aria-label="Options">
                ${this.preview.values.length ? this.preview.values.slice(0, 50).map((x) => html`<span>${x}</span>`) : html`<span class="empty">No values</span>`}
                ${this.preview.values.length > 50 ? html`<span class="hint">and ${this.preview.values.length - 50} more</span>` : nothing}
              </div>`
            : nothing}`;
      }
    }
  }

  private renderForm(v: VariableDef) {
    return html`<div class="form">
      <div class="row">
        <label class="f">Name (used as $name in queries)
          <input .value=${v.name} spellcheck="false" @input=${(e: Event) => this.setCurrent({ ...v, name: (e.target as HTMLInputElement).value.trim() })} /></label>
        <label class="f">Label
          <input .value=${v.label ?? ''} placeholder=${v.name} @input=${(e: Event) => {
            const { label: _l, ...rest } = v;
            const raw = (e.target as HTMLInputElement).value;
            this.setCurrent(raw ? ({ ...rest, label: raw } as VariableDef) : (rest as VariableDef));
          }} /></label>
        <label class="f">Type
          <select @change=${(e: Event) => {
            this.setCurrent(retype(v, (e.target as HTMLSelectElement).value as VarType, this.sources?.datasources[0]?.id ?? ''));
            this.preview = null;
            void this.loadTables();
          }}>
            ${TYPES.map(([t, label]) => html`<option value=${t} ?selected=${t === v.type}>${label}</option>`)}
          </select></label>
      </div>
      ${this.renderTypeFields(v)}
    </div>`;
  }

  override render() {
    if (!this.draft) return nothing;
    const v = this.current;
    return html`<div
      class="dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Variables"
      tabindex="-1"
      @keydown=${(e: KeyboardEvent) => !e.defaultPrevented && e.key === 'Escape' && this.cancel()}
    >
      <header>
        <h3>Variables</h3>
        <button @click=${() => this.cancel()}>Cancel</button>
        <button class="primary" @click=${() => this.apply()}>Apply</button>
      </header>
      ${this.error ? html`<div class="err" role="alert" style="padding: 0 18px 10px">${this.error}</div>` : nothing}
      <div class="body">
        <div>
          <ol>
            ${this.draft.map(
              (x, i) => html`<li aria-current=${i === this.selected ? 'true' : 'false'} @click=${() => this.select(i)}>
                <span class="name">$${x.name}</span>
                <span class="type">${x.type}</span>
                <button title="Move up" aria-label=${`Move ${x.name} up`} ?disabled=${i === 0} @click=${(e: Event) => { e.stopPropagation(); this.move(i, -1); }}>↑</button>
                <button title="Move down" aria-label=${`Move ${x.name} down`} ?disabled=${i === this.draft.length - 1} @click=${(e: Event) => { e.stopPropagation(); this.move(i, 1); }}>↓</button>
                <button title="Remove" aria-label=${`Remove ${x.name}`} @click=${(e: Event) => { e.stopPropagation(); this.removeVar(i); }}>✕</button>
              </li>`,
            )}
          </ol>
          ${this.draft.length === 0 ? html`<p class="empty">No variables.</p>` : nothing}
          <button @click=${() => this.add()}>Add variable</button>
        </div>
        ${v ? this.renderForm(v) : html`<p class="empty">Variables let viewers filter every panel, e.g. by region. Add one to start.</p>`}
      </div>
    </div>`;
  }
}

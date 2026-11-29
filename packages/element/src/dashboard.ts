import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { keyed } from 'lit/directives/keyed.js';
import type { Dashboard, VariableDef } from '@tesserajs/core';
import { controlStyles, resolveMode, themeStyles } from './theme.js';

interface DashboardResponse {
  dashboard?: Dashboard;
  variableOptions?: Record<string, string[]>;
  variableErrors?: Record<string, string>;
  canEdit?: boolean;
  canSave?: boolean;
  canPreview?: boolean;
  error?: string;
}

const TIME_PRESETS: Array<[string, string]> = [
  ['now-15m', 'Last 15 minutes'],
  ['now-1h', 'Last hour'],
  ['now-6h', 'Last 6 hours'],
  ['now-24h', 'Last 24 hours'],
  ['now-7d', 'Last 7 days'],
  ['now-30d', 'Last 30 days'],
  ['now-1y', 'Last year'],
  ['now-10y', 'Last 10 years'],
  ['now-50y', 'Last 50 years'],
  ['now-120y', 'Last 120 years'],
];

/**
 * <tessera-dashboard api="/api/tessera" uid="overview"> renders a saved dashboard. Attributes:
 * time-from, time-to, vars (JSON), theme ("auto" (default) | "light" | "dark"; --tessera-* variables
 * set by the host override the theme). Editors get an Edit button when the store can save.
 * Events: tessera:time-change, tessera:vars-change (detail: every variable's value, after a viewer
 * changes one), tessera:saved.
 */
export class TesseraDashboard extends LitElement {
  static override properties = {
    api: { type: String },
    uid: { type: String },
    timeFrom: { type: String, attribute: 'time-from' },
    timeTo: { type: String, attribute: 'time-to' },
    varsAttr: { type: String, attribute: 'vars' },
    theme: { type: String },
    editing: { state: true },
    canSave: { state: true },
    dashboard: { state: true },
    options: { state: true },
    values: { state: true },
    error: { state: true },
    themeVersion: { state: true },
    refreshKey: { state: true },
    openVar: { state: true },
    draft: { state: true },
    filter: { state: true },
  };

  declare api: string;
  declare uid: string;
  declare timeFrom: string | undefined;
  declare timeTo: string | undefined;
  declare varsAttr: string | undefined;
  declare theme: string | undefined;
  declare editing: boolean;
  declare canSave: boolean;
  private canPreview = false;
  declare dashboard: Dashboard | undefined;
  declare options: Record<string, string[]>;
  private variableErrors: Record<string, string> = {};
  declare values: Record<string, unknown>;
  declare error: string;
  declare themeVersion: number;
  declare refreshKey: number;
  /** Multi-value variable whose menu is open; its choices stay in draft until the menu closes. */
  declare openVar: string;
  declare draft: string[];
  declare filter: string;

  private themeObserver?: MutationObserver;
  private readonly media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : undefined;
  private readonly onThemeChange = () => {
    this.dataset.mode = resolveMode(this.theme);
    this.themeVersion += 1;
  };
  private loadSeq = 0;
  private readonly onOutsidePointer = (e: PointerEvent) => {
    const menu = this.renderRoot.querySelector('.multi.open');
    if (menu && !e.composedPath().includes(menu)) this.closeMenu();
  };

  constructor() {
    super();
    this.api = '';
    this.uid = '';
    this.options = {};
    this.values = {};
    this.error = '';
    this.themeVersion = 0;
    this.refreshKey = 0;
    this.openVar = '';
    this.draft = [];
    this.filter = '';
    this.editing = false;
    this.canSave = false;
  }

  static override styles = [themeStyles, controlStyles, css`
    :host {
      display: block;
      /* Panels reflow by the dashboard's own width, wherever the host puts it. */
      container-type: inline-size;
      color: var(--tsr-text);
      background: var(--tsr-bg);
      padding: var(--tsr-padding);
      font-family: var(--tsr-font);
      font-size: 14px;
    }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; margin-bottom: 16px; }
    h2 { margin: 0; flex: 1; font-size: 18px; font-weight: 600; }
    .field { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tsr-text-muted); }
    .multi { position: relative; }
    .trigger { display: inline-flex; align-items: center; gap: 8px; max-width: 220px; }
    .trigger .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .trigger .caret { font-size: 10px; color: var(--tsr-text-muted); }
    .menu {
      position: absolute; z-index: 10; top: calc(100% + 8px); left: 0;
      min-width: 200px; max-width: min(320px, 90vw); max-height: 300px; overflow: auto;
      padding: 8px; border-radius: var(--tsr-control-radius);
      background: var(--tsr-panel-bg);
      box-shadow: var(--tsr-panel-shadow);
    }
    .menu input[type='search'] { width: 100%; box-sizing: border-box; margin-bottom: 6px; }
    .opt { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 6px; font-size: 13px; color: var(--tsr-text); cursor: pointer; }
    .opt:hover { background: var(--tsr-grid); }
    .opt.all { border-bottom: 1px solid var(--tsr-border); border-radius: 6px 6px 0 0; margin-bottom: 2px; }
    .opt input { margin: 0; }
    .empty { padding: 6px; font-size: 12px; color: var(--tsr-text-muted); }
    .grid { display: grid; grid-template-columns: repeat(24, minmax(0, 1fr)); grid-auto-rows: var(--tessera-row-height, 36px); gap: var(--tsr-gap); }
    .grid > tessera-panel { grid-column: var(--x) / span var(--w); grid-row: var(--y) / span var(--h); }
    /* Narrow: authored positions no longer fit. Small tiles go two per row, the rest full width,
       in reading order. Two columns, not 24: 23 gaps of a host's gap would overflow a phone. */
    @container (max-width: 767px) {
      .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .grid > tessera-panel { grid-column: auto / span var(--w-narrow); grid-row: auto / span var(--h); }
    }
    input.text { width: 140px; }
    .var-error { color: var(--tsr-critical); max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .error { padding: 16px; border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow); color: var(--tsr-critical); }
  `];

  override connectedCallback() {
    super.connectedCallback();
    // Re-theme without refetching when the host flips its theme class or attribute.
    this.dataset.mode = resolveMode(this.theme);
    this.themeObserver = new MutationObserver(this.onThemeChange);
    this.media?.addEventListener?.('change', this.onThemeChange);
    for (const el of [document.documentElement, document.body]) {
      this.themeObserver.observe(el, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    }
    document.addEventListener('pointerdown', this.onOutsidePointer);
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has('theme') && this.isConnected) this.onThemeChange();
    // A different dashboard starts from its own default time range.
    if (changed.has('uid') && changed.get('uid')) {
      this.timeFrom = undefined;
      this.timeTo = undefined;
      this.dashboard = undefined;
    }
  }

  override updated(changed: PropertyValues) {
    if ((changed.has('uid') || changed.has('api')) && this.uid) void this.load();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.themeObserver?.disconnect();
    this.media?.removeEventListener?.('change', this.onThemeChange);
    document.removeEventListener('pointerdown', this.onOutsidePointer);
  }

  private async load() {
    const seq = ++this.loadSeq;
    try {
      const res = await fetch(`${this.api}/dashboards/${encodeURIComponent(this.uid)}`, { credentials: 'same-origin' });
      const body = (await res.json()) as DashboardResponse;
      if (seq !== this.loadSeq) return; // a newer uid was set meanwhile
      if (!res.ok || !body.dashboard) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.dashboard = body.dashboard;
      this.options = body.variableOptions ?? {};
      this.variableErrors = body.variableErrors ?? {};
      this.canSave = body.canSave === true;
      this.canPreview = body.canPreview === true;
      this.editing = false;
      const fromAttr = this.varsAttr ? (JSON.parse(this.varsAttr) as Record<string, unknown>) : {};
      this.values = Object.fromEntries(body.dashboard.variables.map((v) => [v.name, fromAttr[v.name] ?? this.initial(v)]));
      this.timeFrom ??= body.dashboard.time.from;
      this.timeTo ??= body.dashboard.time.to;
      this.error = '';
    } catch (err) {
      if (seq === this.loadSeq) this.error = err instanceof Error ? err.message : String(err);
    }
  }

  private initial(v: VariableDef): unknown {
    if (v.default !== undefined) return v.default;
    const opts = this.optionsOf(v);
    if ((v.type === 'custom' || v.type === 'query') && v.multi) return opts;
    return opts[0] ?? '';
  }

  /** The editor is a separate chunk, loaded the first time someone edits. */
  private async startEdit() {
    try {
      await import('./editor/index.js');
      this.editing = true;
    } catch (err) {
      this.error = `Could not load the editor: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  private endEdit(e: CustomEvent<{ dashboard?: Dashboard; reload?: boolean }>) {
    this.editing = false;
    if (e.detail.dashboard) {
      const variablesChanged = JSON.stringify(e.detail.dashboard.variables) !== JSON.stringify(this.dashboard?.variables);
      this.dashboard = e.detail.dashboard;
      // New or changed variables need their options and starting values from the server.
      if (variablesChanged) void this.load();
      this.dispatchEvent(new CustomEvent('tessera:saved', { detail: { dashboard: e.detail.dashboard }, bubbles: true, composed: true }));
    }
    if (e.detail.reload) void this.load();
  }

  private setTime(from: string) {
    this.timeFrom = from;
    this.timeTo = 'now';
    this.dispatchEvent(new CustomEvent('tessera:time-change', { detail: { from, to: 'now' }, bubbles: true, composed: true }));
  }

  private setVar(v: VariableDef, value: unknown) {
    this.applyValues({ ...this.values, [v.name]: value });
  }

  /** A viewer's change: hosts can keep it in the URL. */
  private applyValues(values: Record<string, unknown>) {
    this.values = values;
    this.dispatchEvent(new CustomEvent('tessera:vars-change', { detail: { vars: values }, bubbles: true, composed: true }));
  }

  private openMenu(v: VariableDef) {
    const current = this.values[v.name];
    this.draft = Array.isArray(current) ? current.map(String) : [];
    this.filter = '';
    this.openVar = v.name;
  }

  /** Applies the draft once, so ticking several boxes runs the panel queries once. */
  private closeMenu() {
    const name = this.openVar;
    if (!name) return;
    this.openVar = '';
    const current = this.values[name];
    const before = Array.isArray(current) ? current.map(String) : [];
    if (before.length !== this.draft.length || before.some((o, i) => o !== this.draft[i])) {
      this.applyValues({ ...this.values, [name]: this.draft });
    }
  }

  private optionsOf(v: VariableDef): string[] {
    return v.type === 'custom' ? v.options : v.type === 'query' ? this.options[v.name] ?? [] : v.type === 'identifier' ? v.allowed : [];
  }

  private renderVariable(v: VariableDef) {
    if (v.type === 'textbox') {
      // Applies on Enter or leaving the field, so typing does not run the queries on each key.
      return html`<label class="field">
        ${v.label ?? v.name}
        <input
          class="text"
          type=${v.valueType === 'number' ? 'number' : 'text'}
          maxlength=${v.maxLength ?? 256}
          .value=${String(this.values[v.name] ?? '')}
          @change=${(e: Event) => this.setVar(v, (e.target as HTMLInputElement).value)}
        />
      </label>`;
    }
    const opts = this.optionsOf(v);
    const label = v.label ?? v.name;
    const failed = this.variableErrors[v.name];
    if (failed) return html`<span class="field var-error" title=${failed}>${label}: options failed to load (${failed})</span>`;
    const multi = (v.type === 'custom' || v.type === 'query') && v.multi === true;
    if (!multi) {
      const current = this.values[v.name];
      return html`<label class="field">
        ${label}
        <select @change=${(e: Event) => this.setVar(v, (e.target as HTMLSelectElement).value)}>
          ${opts.map((o) => html`<option value=${o} ?selected=${current === o}>${o}</option>`)}
        </select>
      </label>`;
    }

    const open = this.openVar === v.name;
    const current = this.values[v.name];
    const chosen = open ? this.draft : Array.isArray(current) ? current.map(String) : [];
    const summary =
      chosen.length === 0 ? 'None' : chosen.length === opts.length ? 'All' : chosen.length === 1 ? chosen[0] : `${chosen.length} selected`;
    // Keep the options' own order, so the applied value does not depend on click order.
    const toggle = (o: string, on: boolean) => {
      this.draft = opts.filter((x) => (x === o ? on : this.draft.includes(x)));
    };
    const q = this.filter.trim().toLowerCase();
    const shown = q ? opts.filter((o) => o.toLowerCase().includes(q)) : opts;
    return html`<div class="field">
      <span>${label}</span>
      <div class="multi ${open ? 'open' : ''}" @keydown=${(e: KeyboardEvent) => e.key === 'Escape' && this.closeMenu()}>
        <button
          type="button"
          class="trigger"
          aria-haspopup="true"
          aria-expanded=${open ? 'true' : 'false'}
          title=${chosen.join(', ')}
          @click=${() => (open ? this.closeMenu() : this.openMenu(v))}
        >
          <span class="text">${summary}</span><span class="caret" aria-hidden="true">▼</span>
        </button>
        ${open
          ? html`<div class="menu" role="group" aria-label=${label}>
              ${opts.length > 8
                ? html`<input
                    type="search"
                    placeholder="Search"
                    aria-label=${`Search ${label}`}
                    .value=${this.filter}
                    @input=${(e: Event) => (this.filter = (e.target as HTMLInputElement).value)}
                  />`
                : nothing}
              ${q
                ? nothing
                : html`<label class="opt all">
                    <input
                      type="checkbox"
                      .checked=${chosen.length === opts.length && opts.length > 0}
                      .indeterminate=${chosen.length > 0 && chosen.length < opts.length}
                      @change=${(e: Event) => (this.draft = (e.target as HTMLInputElement).checked ? [...opts] : [])}
                    />
                    Select all
                  </label>`}
              ${shown.map(
                (o) => html`<label class="opt">
                  <input type="checkbox" .checked=${chosen.includes(o)} @change=${(e: Event) => toggle(o, (e.target as HTMLInputElement).checked)} />
                  ${o}
                </label>`,
              )}
              ${shown.length === 0 ? html`<div class="empty">No matches</div>` : nothing}
            </div>`
          : nothing}
      </div>
    </div>`;
  }

  override render() {
    if (this.error) return html`<div class="error">${this.error}</div>`;
    const d = this.dashboard;
    if (!d) return html`<div>Loading…</div>`;
    const presets = TIME_PRESETS.some(([v]) => v === this.timeFrom) ? TIME_PRESETS : [[this.timeFrom ?? '', this.timeFrom ?? ''], ...TIME_PRESETS];
    return html`
      <div class="bar">
        <h2>${this.editing ? '' : d.title}</h2>
        ${d.variables.map((v) => this.renderVariable(v))}
        <label class="field">
          Time
          <select @change=${(e: Event) => this.setTime((e.target as HTMLSelectElement).value)}>
            ${presets.map(([v, label]) => html`<option value=${v} ?selected=${v === this.timeFrom}>${label}</option>`)}
          </select>
        </label>
        <button @click=${() => (this.refreshKey += 1)} title="Run the queries again">Refresh</button>
        ${this.canSave && !this.editing ? html`<button @click=${() => this.startEdit()}>Edit</button>` : nothing}
      </div>
      ${this.editing
        ? html`<tessera-dashboard-editor
            .api=${this.api}
            .dashboard=${d}
            .timeFrom=${this.timeFrom ?? d.time.from}
            .timeTo=${this.timeTo ?? d.time.to}
            .vars=${this.values}
            .canPreview=${this.canPreview}
            .themeVersion=${this.themeVersion}
            .refreshKey=${this.refreshKey}
            @tessera:edit-end=${this.endEdit}
          ></tessera-dashboard-editor>`
        : keyed(d.uid, html`<div class="grid">
        ${[...d.panels].sort((a, b) => a.gridPos.y - b.gridPos.y || a.gridPos.x - b.gridPos.x).map(
          (p) => html`<tessera-panel
            style="--x: ${p.gridPos.x + 1}; --y: ${p.gridPos.y + 1}; --w: ${p.gridPos.w}; --h: ${p.gridPos.h}; --w-narrow: ${p.gridPos.w <= 6 ? 1 : 2}"
            .api=${this.api}
            .dashboardUid=${d.uid}
            .panel=${p}
            .timeFrom=${this.timeFrom ?? d.time.from}
            .timeTo=${this.timeTo ?? d.time.to}
            .vars=${this.values}
            .themeVersion=${this.themeVersion}
            .refreshKey=${this.refreshKey}
          ></tessera-panel>`,
        )}
      </div>`)}
    `;
  }
}

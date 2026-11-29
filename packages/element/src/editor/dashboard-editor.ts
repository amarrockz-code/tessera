import { LitElement, css, html, nothing, type PropertyValues } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import type { Dashboard, GridPos, Panel } from '@tesserajs/core';
import type { PanelQueryMode } from '../panel.js';
import { controlStyles } from '../theme.js';
import { compact, nextSlot, nudge, place } from './layout.js';
import { getJson, type DatasourceList } from './api.js';

interface VersionInfo {
  version: number;
  createdAt: string;
  createdBy: string | null;
  message: string | null;
}

interface Drag {
  id: number;
  kind: 'move' | 'resize';
  startX: number;
  startY: number;
  start: GridPos;
  base: Panel[];
  colW: number;
  rowH: number;
}

type Notice = { kind: 'info' | 'error'; text: string } | null;

const sameQuery = (a: Panel, b: Panel) => a.datasource === b.datasource && JSON.stringify(a.targets) === JSON.stringify(b.targets);
const comparable = (d: Dashboard) => JSON.stringify({ ...d, version: undefined });
const sameVariables = (a: Dashboard, b: Dashboard) => JSON.stringify(a.variables) === JSON.stringify(b.variables);

/**
 * Edit mode of <tessera-dashboard>: arrange panels on the grid (drag the header to move, the
 * corner to resize, or focus a panel and use the arrow keys), add, duplicate, remove and edit them,
 * restore an old version, and save. A save from an outdated copy is refused by the server (409);
 * the editor then offers to load the newer version or to save over it.
 * Fires `tessera:edit-end` with { dashboard } after a save, { reload } to load the newer version,
 * or {} when changes are discarded.
 */
export class TesseraDashboardEditor extends LitElement {
  static override properties = {
    api: { type: String },
    dashboard: { attribute: false },
    timeFrom: { type: String },
    timeTo: { type: String },
    vars: { attribute: false },
    canPreview: { type: Boolean },
    themeVersion: { type: Number },
    refreshKey: { type: Number },
    working: { state: true },
    editing: { state: true },
    dragId: { state: true },
    history: { state: true },
    saving: { state: true },
    conflict: { state: true },
    notice: { state: true },
    message: { state: true },
    dialog: { state: true },
    canManage: { state: true },
  };

  declare api: string;
  /** The dashboard as last saved. */
  declare dashboard: Dashboard;
  declare timeFrom: string;
  declare timeTo: string;
  declare vars: Record<string, unknown>;
  declare canPreview: boolean;
  declare themeVersion: number;
  declare refreshKey: number;
  declare working: Dashboard;
  /** Panel open in the panel editor; `isNew` until applied. */
  declare editing: { panel: Panel; isNew: boolean } | null;
  declare dragId: number | null;
  declare history: VersionInfo[] | null;
  declare saving: boolean;
  /** The newer version someone else saved, after a 409. */
  declare conflict: number | null;
  declare notice: Notice;
  declare message: string;
  declare dialog: 'variables' | 'datasources' | null;
  declare canManage: boolean;
  private drag: Drag | null = null;
  private preview: { key: string; vars: Record<string, unknown> } = { key: '', vars: {} };

  private readonly beforeUnload = (e: BeforeUnloadEvent) => {
    if (this.dirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  constructor() {
    super();
    this.api = '';
    this.vars = {};
    this.canPreview = false;
    this.themeVersion = 0;
    this.refreshKey = 0;
    this.editing = null;
    this.dragId = null;
    this.history = null;
    this.saving = false;
    this.conflict = null;
    this.notice = null;
    this.message = '';
    this.dialog = null;
    this.canManage = false;
  }

  static override styles = [controlStyles, css`
    :host { display: block; container-type: inline-size; }
    .toolbar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 16px; padding: 10px 12px;
      border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow);
    }
    .toolbar .title { flex: 1 1 220px; font-size: 16px; font-weight: 600; }
    .toolbar .msg { flex: 1 1 200px; }
    .status { font-size: 12px; color: var(--tsr-text-muted); }
    .status.dirty { color: var(--tsr-warning); }
    .notice { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-bottom: 16px; padding: 10px 14px; border-radius: var(--tsr-radius); box-shadow: var(--tsr-raised-shadow); font-size: 13px; }
    .notice.error { color: var(--tsr-critical); }
    .notice .text { flex: 1; }
    .grid {
      display: grid; grid-template-columns: repeat(24, minmax(0, 1fr)); grid-auto-rows: var(--tessera-row-height, 36px); gap: var(--tsr-gap);
      min-height: 200px; touch-action: none;
    }
    .cell { position: relative; display: flex; min-width: 0; min-height: 0; grid-column: var(--x) / span var(--w); grid-row: var(--y) / span var(--h); }
    .cell > tessera-panel { flex: 1; }
    .cell.dragging { z-index: 2; }
    .cell.dragging > tessera-panel { outline: 2px dashed var(--tsr-accent); outline-offset: 4px; }
    .move { position: absolute; top: 0; left: 0; right: 0; height: 34px; cursor: move; border-radius: var(--tsr-radius) var(--tsr-radius) 0 0; }
    .move:focus-visible { outline: 2px solid var(--tsr-accent); outline-offset: 2px; }
    .tools { position: absolute; top: 6px; right: 8px; display: flex; gap: 6px; opacity: 0; transition: opacity 0.15s ease; }
    .cell:hover .tools, .cell:focus-within .tools, .cell.dragging .tools { opacity: 1; }
    .tools button { padding: 3px 9px; font-size: 12px; }
    .resize {
      position: absolute; right: 2px; bottom: 2px; width: 18px; height: 18px; cursor: nwse-resize;
      background: linear-gradient(135deg, transparent 50%, var(--tsr-text-muted) 50%, var(--tsr-text-muted) 58%, transparent 58%, transparent 70%, var(--tsr-text-muted) 70%, var(--tsr-text-muted) 78%, transparent 78%);
      border-radius: 0 0 var(--tsr-radius) 0; opacity: 0.6;
    }
    .empty { grid-column: 1 / -1; grid-row: 1 / span 4; display: flex; align-items: center; justify-content: center; color: var(--tsr-text-muted); border-radius: var(--tsr-radius); box-shadow: var(--tsr-inset-shadow); }
    .narrow { display: none; font-size: 12px; color: var(--tsr-text-muted); margin-bottom: 12px; }
    @container (max-width: 767px) {
      .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .cell { grid-column: auto / span var(--w-narrow); grid-row: auto / span var(--h); order: var(--order); }
      .move, .resize { display: none; }
      .tools { opacity: 1; }
      .narrow { display: block; }
    }
    aside {
      position: fixed; top: 0; right: 0; bottom: 0; z-index: 900; width: min(380px, 100vw); overflow: auto; box-sizing: border-box;
      padding: 18px; background: var(--tsr-panel-bg); color: var(--tsr-text); box-shadow: var(--tsr-panel-shadow); font-family: var(--tsr-font);
    }
    aside header { display: flex; align-items: center; margin-bottom: 14px; }
    aside h3 { flex: 1; margin: 0; font-size: 16px; }
    aside ol { list-style: none; margin: 0; padding: 0; display: grid; gap: 12px; }
    aside li { padding: 12px; border-radius: var(--tsr-control-radius); box-shadow: var(--tsr-raised-shadow); display: grid; gap: 4px; font-size: 13px; }
    aside .meta { font-size: 12px; color: var(--tsr-text-muted); }
    aside .row { display: flex; align-items: center; gap: 8px; }
    aside .row strong { flex: 1; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    window.addEventListener('beforeunload', this.beforeUnload);
    getJson<DatasourceList>(`${this.api}/datasources`).then((l) => (this.canManage = l.canManage), () => {});
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('beforeunload', this.beforeUnload);
  }

  override willUpdate(changed: PropertyValues) {
    if (changed.has('dashboard') && this.dashboard && !this.working) this.working = structuredClone(this.dashboard);
  }

  get dirty(): boolean {
    return !!this.working && comparable(this.working) !== comparable(this.dashboard);
  }

  private setPanels(panels: Panel[]) {
    this.working = { ...this.working, panels };
  }

  /** Saved queries run as saved; with edited variables they preview through /query/adhoc when allowed. */
  private queryMode(p: Panel): PanelQueryMode {
    const saved = this.dashboard.panels.find((s) => s.id === p.id);
    if (saved && sameQuery(saved, p)) return this.canPreview && !sameVariables(this.working, this.dashboard) ? 'adhoc' : 'saved';
    return this.canPreview ? 'adhoc' : 'blocked';
  }

  /**
   * Values for previews under the edited variables: a value is kept only while its variable's
   * definition is unchanged, so the server falls back to the new default instead of refusing it.
   * The same object is returned until something changes, so panels do not refetch on every render.
   */
  private previewVars(): Record<string, unknown> {
    const key = JSON.stringify([this.vars, this.working.variables, this.dashboard.variables]);
    if (key !== this.preview.key) {
      const before = new Map(this.dashboard.variables.map((v) => [v.name, JSON.stringify(v)]));
      const vars = Object.fromEntries(
        this.working.variables.filter((v) => before.get(v.name) === JSON.stringify(v) && v.name in this.vars).map((v) => [v.name, this.vars[v.name]]),
      );
      this.preview = { key, vars };
    }
    return this.preview.vars;
  }

  // ── Panels ──────────────────────────────────────────────────────────────

  private newPanel() {
    const panels = this.working.panels;
    // Most panels on a dashboard share a datasource; start from the most used one.
    const counts = new Map<string, number>();
    for (const p of panels) if (p.datasource) counts.set(p.datasource, (counts.get(p.datasource) ?? 0) + 1);
    const datasource = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const panel: Panel = {
      id: panels.reduce((m, p) => Math.max(m, p.id), 0) + 1,
      type: 'timeseries',
      title: 'New panel',
      gridPos: nextSlot(panels),
      ...(datasource ? { datasource } : {}),
      targets: [{ refId: 'A' }],
    };
    this.editing = { panel, isNew: true };
  }

  private applyPanel(p: Panel) {
    const isNew = this.editing?.isNew;
    this.editing = null;
    this.setPanels(isNew ? [...this.working.panels, p] : this.working.panels.map((x) => (x.id === p.id ? p : x)));
  }

  private duplicate(p: Panel) {
    const id = this.working.panels.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    const copy: Panel = { ...structuredClone(p), id, title: `${p.title} (copy)` };
    this.setPanels(place([...this.working.panels, copy], id, { ...p.gridPos, y: p.gridPos.y + p.gridPos.h }));
  }

  private removePanel(p: Panel) {
    if (!window.confirm(`Remove the panel "${p.title}"?`)) return;
    this.setPanels(compact(this.working.panels.filter((x) => x.id !== p.id)));
  }

  // ── Grid: drag, resize, keys ────────────────────────────────────────────

  private startDrag(e: PointerEvent, p: Panel, kind: Drag['kind']) {
    if (e.button !== 0) return;
    const grid = this.renderRoot.querySelector('.grid') as HTMLElement;
    const cs = getComputedStyle(grid);
    const gap = parseFloat(cs.columnGap) || 0;
    const row = parseFloat(cs.gridAutoRows) || 36;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.drag = {
      id: p.id, kind, startX: e.clientX, startY: e.clientY, start: p.gridPos, base: this.working.panels,
      colW: (grid.clientWidth + gap) / 24, rowH: row + gap,
    };
    this.dragId = p.id;
  }

  private onDrag(e: PointerEvent) {
    const d = this.drag;
    if (!d) return;
    const dx = Math.round((e.clientX - d.startX) / d.colW);
    const dy = Math.round((e.clientY - d.startY) / d.rowH);
    const s = d.start;
    const pos = d.kind === 'move' ? { ...s, x: s.x + dx, y: s.y + dy } : { ...s, w: s.w + dx, h: s.h + dy };
    const next = place(d.base, d.id, pos);
    if (JSON.stringify(next.map((p) => p.gridPos)) !== JSON.stringify(this.working.panels.map((p) => p.gridPos))) this.setPanels(next);
  }

  private endDrag() {
    this.drag = null;
    this.dragId = null;
  }

  private onKey(e: KeyboardEvent, p: Panel) {
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    this.setPanels(nudge(this.working.panels, p.id, e.key, e.shiftKey));
  }

  // ── Save, discard, history ──────────────────────────────────────────────

  private async save(overwrite?: number) {
    this.saving = true;
    this.notice = null;
    try {
      const res = await fetch(`${this.api}/dashboards/${encodeURIComponent(this.working.uid)}`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          dashboard: this.working,
          expectedVersion: overwrite ?? this.dashboard.version ?? 0,
          ...(this.message.trim() ? { message: this.message.trim() } : {}),
        }),
      });
      const body = (await res.json()) as { dashboard?: Dashboard; error?: string; currentVersion?: number | null };
      if (res.status === 409) {
        this.conflict = body.currentVersion ?? 0;
        return;
      }
      if (!res.ok || !body.dashboard) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.conflict = null;
      this.working = body.dashboard; // not dirty any more, so leaving does not warn
      this.dashboard = body.dashboard;
      this.dispatchEvent(new CustomEvent('tessera:edit-end', { detail: { dashboard: body.dashboard } }));
    } catch (err) {
      this.notice = { kind: 'error', text: `Not saved: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      this.saving = false;
    }
  }

  private discard() {
    if (this.dirty && !window.confirm('Discard your unsaved changes?')) return;
    this.working = this.dashboard;
    this.dispatchEvent(new CustomEvent('tessera:edit-end', { detail: {} }));
  }

  private loadTheirs() {
    if (!window.confirm(`Load version ${this.conflict} and lose your unsaved changes?`)) return;
    this.working = this.dashboard;
    this.dispatchEvent(new CustomEvent('tessera:edit-end', { detail: { reload: true } }));
  }

  private async openHistory() {
    this.history = [];
    try {
      const body = await this.getJson<{ versions: VersionInfo[] }>(`/dashboards/${encodeURIComponent(this.dashboard.uid)}/versions`);
      this.history = body.versions;
    } catch (err) {
      this.history = null;
      this.notice = { kind: 'error', text: `Could not load the history: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Puts an old version in the editor; it becomes current only when saved. */
  private async restore(v: VersionInfo) {
    if (this.dirty && !window.confirm('Replace your unsaved changes with this version?')) return;
    try {
      const { dashboard } = await this.getJson<{ dashboard: Dashboard }>(`/dashboards/${encodeURIComponent(this.dashboard.uid)}/versions/${v.version}`);
      this.working = { ...dashboard, version: this.dashboard.version };
      this.history = null;
      this.notice = { kind: 'info', text: `Version ${v.version} is in the editor. Save to make it the current version.` };
      if (!this.message) this.message = `Restore version ${v.version}`;
    } catch (err) {
      this.notice = { kind: 'error', text: `Could not load version ${v.version}: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  private async getJson<T>(path: string): Promise<T> {
    const res = await fetch(`${this.api}${path}`, { credentials: 'same-origin' });
    const body = (await res.json()) as T & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    return body;
  }

  // ── Render ──────────────────────────────────────────────────────────────

  /** `order` is the reading position, used by the narrow layout; DOM order never changes while editing. */
  private renderCell(p: Panel, order: number) {
    const g = p.gridPos;
    const mode = this.queryMode(p);
    return html`<div
      class="cell ${this.dragId === p.id ? 'dragging' : ''}"
      data-id=${p.id}
      style="--x: ${g.x + 1}; --y: ${g.y + 1}; --w: ${g.w}; --h: ${g.h}; --w-narrow: ${g.w <= 6 ? 1 : 2}; --order: ${order}"
    >
      <tessera-panel
        .api=${this.api}
        .dashboardUid=${this.dashboard.uid}
        .panel=${p}
        .query=${mode}
        .variables=${this.working.variables}
        .timeFrom=${this.timeFrom}
        .timeTo=${this.timeTo}
        .vars=${mode === 'adhoc' ? this.previewVars() : this.vars}
        .themeVersion=${this.themeVersion}
        .refreshKey=${this.refreshKey}
      ></tessera-panel>
      <div
        class="move"
        role="button"
        tabindex="0"
        title="Drag to move. With the keyboard: arrows move, Shift+arrows resize."
        aria-label=${`Move ${p.title}`}
        @pointerdown=${(e: PointerEvent) => this.startDrag(e, p, 'move')}
        @pointermove=${this.onDrag}
        @pointerup=${this.endDrag}
        @pointercancel=${this.endDrag}
        @keydown=${(e: KeyboardEvent) => this.onKey(e, p)}
      ></div>
      <div class="tools">
        <button @click=${() => (this.editing = { panel: p, isNew: false })} aria-label=${`Edit ${p.title}`}>Edit</button>
        <button @click=${() => this.duplicate(p)} aria-label=${`Duplicate ${p.title}`}>Duplicate</button>
        <button @click=${() => this.removePanel(p)} aria-label=${`Remove ${p.title}`}>Remove</button>
      </div>
      <div
        class="resize"
        title="Drag to resize"
        @pointerdown=${(e: PointerEvent) => this.startDrag(e, p, 'resize')}
        @pointermove=${this.onDrag}
        @pointerup=${this.endDrag}
        @pointercancel=${this.endDrag}
      ></div>
    </div>`;
  }

  private renderHistory() {
    const list = this.history!;
    return html`<aside aria-label="Version history">
      <header><h3>Version history</h3><button @click=${() => (this.history = null)}>Close</button></header>
      ${list.length === 0 ? html`<p class="meta">Loading…</p>` : nothing}
      <ol>
        ${list.map(
          (v) => html`<li>
            <div class="row">
              <strong>Version ${v.version}</strong>
              ${v.version === this.dashboard.version
                ? html`<span class="meta">current</span>`
                : html`<button @click=${() => this.restore(v)}>Restore</button>`}
            </div>
            <span class="meta">${new Date(v.createdAt).toLocaleString()}${v.createdBy ? ` · ${v.createdBy}` : ''}</span>
            ${v.message ? html`<span>${v.message}</span>` : nothing}
          </li>`,
        )}
      </ol>
    </aside>`;
  }

  override render() {
    const w = this.working;
    if (!w) return nothing;
    // Cells stay in the working copy's order (keyed), so a moved panel keeps its element and data.
    const order = new Map([...w.panels].sort((a, b) => a.gridPos.y - b.gridPos.y || a.gridPos.x - b.gridPos.x).map((p, i) => [p.id, i]));
    const editing = this.editing;
    return html`
      <div class="toolbar">
        <input class="title" aria-label="Dashboard title" .value=${w.title} @input=${(e: Event) => (this.working = { ...w, title: (e.target as HTMLInputElement).value })} />
        <button @click=${() => this.newPanel()}>Add panel</button>
        <button @click=${() => (this.dialog = 'variables')}>Variables${w.variables.length ? ` (${w.variables.length})` : ''}</button>
        ${this.canManage ? html`<button @click=${() => (this.dialog = 'datasources')}>Datasources</button>` : nothing}
        <button @click=${() => this.openHistory()} ?disabled=${!this.dashboard.version}>History</button>
        <input class="msg" aria-label="Change note" placeholder="What changed? (optional)" maxlength="500" .value=${this.message}
          @input=${(e: Event) => (this.message = (e.target as HTMLInputElement).value)} />
        <span class="status ${this.dirty ? 'dirty' : ''}" role="status">${this.dirty ? 'Unsaved changes' : 'No changes'}</span>
        <button @click=${() => this.discard()}>${this.dirty ? 'Discard' : 'Done'}</button>
        <button class="primary" ?disabled=${this.saving || !this.dirty || !w.title.trim()} @click=${() => this.save()}>${this.saving ? 'Saving…' : 'Save'}</button>
      </div>
      ${this.conflict !== null
        ? html`<div class="notice error" role="alert">
            <span class="text">Someone else saved version ${this.conflict} while you were editing.</span>
            <button @click=${() => this.loadTheirs()}>Load version ${this.conflict}</button>
            <button @click=${() => this.save(this.conflict!)}>Save mine over it</button>
          </div>`
        : nothing}
      ${this.notice
        ? html`<div class="notice ${this.notice.kind}" role=${this.notice.kind === 'error' ? 'alert' : 'status'}>
            <span class="text">${this.notice.text}</span><button @click=${() => (this.notice = null)}>Dismiss</button>
          </div>`
        : nothing}
      <p class="narrow">Widen the window to move and resize panels.</p>
      <div class="grid">
        ${w.panels.length === 0 ? html`<div class="empty">No panels yet. Use Add panel.</div>` : nothing}
        ${repeat(w.panels, (p) => p.id, (p) => this.renderCell(p, order.get(p.id)!))}
      </div>
      ${this.history ? this.renderHistory() : nothing}
      ${editing
        ? html`<tessera-panel-editor
            .api=${this.api}
            .dashboardUid=${w.uid}
            .panel=${editing.panel}
            .saved=${editing.isNew ? undefined : this.dashboard.panels.find((s) => s.id === editing.panel.id)}
            .variables=${w.variables}
            .timeFrom=${this.timeFrom}
            .timeTo=${this.timeTo}
            .vars=${this.previewVars()}
            .canPreview=${this.canPreview}
            .themeVersion=${this.themeVersion}
            .isNew=${editing.isNew}
            @apply=${(e: CustomEvent<Panel>) => this.applyPanel(e.detail)}
            @cancel=${() => (this.editing = null)}
          ></tessera-panel-editor>`
        : nothing}
      ${this.dialog === 'variables'
        ? html`<tessera-variables-editor
            .api=${this.api}
            .variables=${w.variables}
            .canPreview=${this.canPreview}
            @apply=${(e: CustomEvent<Dashboard['variables']>) => {
              this.dialog = null;
              this.working = { ...this.working, variables: e.detail };
            }}
            @cancel=${() => (this.dialog = null)}
          ></tessera-variables-editor>`
        : nothing}
      ${this.dialog === 'datasources'
        ? html`<tessera-datasource-admin .api=${this.api} @close=${() => (this.dialog = null)}></tessera-datasource-admin>`
        : nothing}
    `;
  }
}

import { LitElement, css, html, type PropertyValues } from 'lit';
import type { DataFrame, Panel, VariableDef } from '@tesserajs/core';
import { loadRenderer, readTheme, type PanelRenderer } from '@tesserajs/viz';
import { resolveMode, themeStyles } from './theme.js';

interface QueryResponse {
  results?: Array<{ refId: string; frames?: DataFrame[]; error?: string }>;
  error?: string;
}

/**
 * How a panel gets its data. saved: the server runs the saved query (viewers). adhoc: the
 * editor's unsaved query, sent to /query/adhoc (needs query.adhoc). blocked: unsaved, no preview.
 */
export type PanelQueryMode = 'saved' | 'adhoc' | 'blocked';

/** One panel: queries only once visible, redraws on theme change without refetching. */
export class TesseraPanel extends LitElement {
  static override properties = {
    api: { type: String },
    dashboardUid: { type: String },
    panel: { attribute: false },
    timeFrom: { type: String },
    timeTo: { type: String },
    vars: { attribute: false },
    themeVersion: { type: Number },
    refreshKey: { type: Number },
    query: { attribute: false },
    variables: { attribute: false },
    state: { state: true },
    message: { state: true },
  };

  declare api: string;
  declare dashboardUid: string;
  declare panel: Panel;
  declare timeFrom: string;
  declare timeTo: string;
  declare vars: Record<string, unknown>;
  declare themeVersion: number;
  declare refreshKey: number;
  declare query: PanelQueryMode;
  /** The dashboard's variable definitions; sent with adhoc queries. */
  declare variables: VariableDef[];
  declare state: 'idle' | 'loading' | 'ready' | 'error';
  declare message: string;

  private renderer?: PanelRenderer;
  private frames: DataFrame[] = [];
  private visible = false;
  private abort?: AbortController;
  private io?: IntersectionObserver;
  private ro?: ResizeObserver;
  private queryKey = '';
  private viewKey = '';

  constructor() {
    super();
    this.state = 'idle';
    this.message = '';
    this.themeVersion = 0;
    this.refreshKey = 0;
    this.query = 'saved';
    this.variables = [];
  }

  static override styles = [themeStyles, css`
    :host {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--tsr-panel-bg);
      border: var(--tsr-panel-border);
      border-radius: var(--tsr-radius);
      box-shadow: var(--tsr-panel-shadow);
      overflow: hidden;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--tsr-text);
    }
    header .title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .spinner {
      width: 10px; height: 10px; border-radius: 50%;
      border: 2px solid var(--tsr-border);
      border-top-color: var(--tsr-accent);
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .body { position: relative; flex: 1; min-height: 0; padding: 8px 12px 10px; container-type: size; }
    .canvas { position: absolute; inset: 8px 12px 10px; }
    .note {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      padding: 12px; text-align: center; font-size: 12px; color: var(--tsr-text-muted);
    }
    .note.error { color: var(--tsr-critical); }
  `];

  override connectedCallback() {
    super.connectedCallback();
    // Inside <tessera-dashboard> the theme is inherited; on its own, a panel picks one itself.
    if (!getComputedStyle(this).getPropertyValue('--tsr-text').trim()) this.dataset.mode = resolveMode(this.getAttribute('theme'));
    this.io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !this.visible) {
        this.visible = true;
        void this.fetchData();
      }
    });
    this.io.observe(this);
    this.ro = new ResizeObserver(() => this.renderer?.resize());
    this.ro.observe(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.io?.disconnect();
    this.ro?.disconnect();
    this.abort?.abort();
    this.renderer?.dispose();
    this.renderer = undefined;
  }

  protected override updated(changed: PropertyValues) {
    // A panel that only moved or was resized keeps its data; a new query or visual does not.
    const queryKey = JSON.stringify([this.panel?.datasource, this.panel?.targets, this.query, this.query === 'adhoc' ? this.variables : 0]);
    const viewKey = JSON.stringify([this.panel?.type, this.panel?.options]);
    const queryChanged = this.queryKey !== '' && queryKey !== this.queryKey;
    const viewChanged = this.viewKey !== '' && viewKey !== this.viewKey;
    this.queryKey = queryKey;
    this.viewKey = viewKey;
    // Initial values arrive with `undefined` as the old value; the first fetch waits for visibility instead.
    const refetch = queryChanged || ['timeFrom', 'timeTo', 'vars', 'refreshKey'].some((k) => changed.has(k) && changed.get(k) !== undefined);
    if (viewChanged) {
      this.renderer?.dispose();
      this.renderer = undefined;
    }
    if (refetch && this.visible) void this.fetchData();
    else if (viewChanged && this.state === 'ready') {
      this.draw().catch((err: unknown) => {
        this.state = 'error';
        this.message = err instanceof Error ? err.message : String(err);
      });
    }
    else if (changed.has('themeVersion') && this.renderer) this.renderer.update(this.frames, readTheme(this));
  }

  private async fetchData() {
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    if (this.query === 'blocked') {
      this.state = 'error';
      this.message = 'Save to see the results of this changed query (previewing unsaved queries needs the query.adhoc permission)';
      return;
    }
    // A new panel before its query is written: nothing to run yet.
    if (this.query === 'adhoc' && (this.panel.targets ?? []).every((t) => Object.keys(t).every((k) => k === 'refId'))) {
      this.state = 'error';
      this.message = 'No query yet: write one, then Run';
      return;
    }
    this.state = 'loading';
    try {
      const common = { timeRange: { from: this.timeFrom, to: this.timeTo }, vars: this.vars, maxDataPoints: Math.max(100, Math.round(this.clientWidth)) };
      const adhoc = this.query === 'adhoc';
      const res = await fetch(`${this.api}/query${adhoc ? '/adhoc' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        signal: ac.signal,
        body: JSON.stringify(
          adhoc
            ? { ...common, datasource: this.panel.datasource, targets: this.panel.targets, variables: this.variables }
            : { ...common, dashboardUid: this.dashboardUid, panelId: this.panel.id },
        ),
      });
      const body = (await res.json()) as QueryResponse;
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      const failed = body.results?.find((r) => r.error);
      if (failed) throw new Error(failed.error);
      this.frames = (body.results ?? []).flatMap((r) => r.frames ?? []);
      await this.draw();
      this.state = 'ready';
    } catch (err) {
      if (ac.signal.aborted) return;
      this.state = 'error';
      this.message = err instanceof Error ? err.message : String(err);
    }
  }

  private async draw() {
    const theme = readTheme(this);
    if (this.renderer) {
      this.renderer.update(this.frames, theme);
      return;
    }
    const factory = await loadRenderer(this.panel.type);
    await this.updateComplete;
    if (this.renderer) return; // another draw finished first
    const host = this.renderRoot.querySelector('.canvas') as HTMLElement;
    host.replaceChildren();
    this.renderer = factory(host, { type: this.panel.type, options: this.panel.options }, this.frames, theme);
  }

  override render() {
    return html`
      <header>
        <span class="title" title=${this.panel?.title ?? ''}>${this.panel?.title}</span>
        ${this.state === 'loading' ? html`<span class="spinner" aria-label="Loading"></span>` : null}
      </header>
      <div class="body">
        <div class="canvas"></div>
        ${this.state === 'error' ? html`<div class="note error">${this.message}</div>` : null}
        ${this.state === 'ready' && this.frames.every((f) => (f.fields[0]?.values.length ?? 0) === 0)
          ? html`<div class="note">No data in this time range</div>`
          : null}
      </div>
    `;
  }
}

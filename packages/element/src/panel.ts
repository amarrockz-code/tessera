import { LitElement, css, html, type PropertyValues } from 'lit';
import type { DataFrame, Panel } from '@tesserajs/core';
import { loadRenderer, readTheme, type PanelRenderer } from '@tesserajs/viz';

interface QueryResponse {
  results?: Array<{ refId: string; frames?: DataFrame[]; error?: string }>;
  error?: string;
}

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
  declare state: 'idle' | 'loading' | 'ready' | 'error';
  declare message: string;

  private renderer?: PanelRenderer;
  private frames: DataFrame[] = [];
  private visible = false;
  private abort?: AbortController;
  private io?: IntersectionObserver;
  private ro?: ResizeObserver;

  constructor() {
    super();
    this.state = 'idle';
    this.message = '';
    this.themeVersion = 0;
    this.refreshKey = 0;
  }

  static override styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      background: var(--tessera-panel-bg, #fff);
      border: var(--tessera-panel-border, 1px solid var(--tessera-border, #d0d7de));
      border-radius: var(--tessera-radius, 8px);
      box-shadow: var(--tessera-panel-shadow, none);
      overflow: hidden;
    }
    header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px 0;
      font-size: 13px;
      font-weight: 600;
      color: var(--tessera-text, #1f2328);
    }
    header .title { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .spinner {
      width: 10px; height: 10px; border-radius: 50%;
      border: 2px solid var(--tessera-border, #d0d7de);
      border-top-color: var(--tessera-palette-1, #4e79a7);
      animation: spin 0.8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .body { position: relative; flex: 1; min-height: 0; padding: 8px 12px 10px; container-type: size; }
    .canvas { position: absolute; inset: 8px 12px 10px; }
    .note {
      position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
      padding: 12px; text-align: center; font-size: 12px; color: var(--tessera-text-muted, #656d76);
    }
    .note.error { color: var(--tessera-critical, #cf222e); }
  `;

  override connectedCallback() {
    super.connectedCallback();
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
    // Initial values arrive with `undefined` as the old value; the first fetch waits for visibility instead.
    const refetch = ['timeFrom', 'timeTo', 'vars', 'refreshKey', 'panel'].some((k) => changed.has(k) && changed.get(k) !== undefined);
    if (refetch && this.visible) void this.fetchData();
    else if (changed.has('themeVersion') && this.renderer) this.renderer.update(this.frames, readTheme(this));
  }

  private async fetchData() {
    this.abort?.abort();
    const ac = new AbortController();
    this.abort = ac;
    this.state = 'loading';
    try {
      const res = await fetch(`${this.api}/query`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        signal: ac.signal,
        body: JSON.stringify({
          dashboardUid: this.dashboardUid,
          panelId: this.panel.id,
          timeRange: { from: this.timeFrom, to: this.timeTo },
          vars: this.vars,
          maxDataPoints: Math.max(100, Math.round(this.clientWidth)),
        }),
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
    const host = this.renderRoot.querySelector('.canvas') as HTMLElement;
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

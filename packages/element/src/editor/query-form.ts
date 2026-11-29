import { LitElement, css, html, nothing } from 'lit';
import type { Target } from '@tesserajs/core';
import { controlStyles } from '../theme.js';
import type { SqlTable } from './sql-complete.js';

type Schema = Record<string, unknown>;

interface Variant {
  label: string;
  properties: Record<string, Schema>;
  required: string[];
}

const human = (name: string) => {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The plugin's query schema as one or more variants (a oneOf is a choice between query kinds). */
export function variantsOf(schema: Schema): Variant[] {
  const baseProps = (schema.properties ?? {}) as Record<string, Schema>;
  const baseReq = (schema.required ?? []) as string[];
  const branches = Array.isArray(schema.oneOf) ? (schema.oneOf as Schema[]) : [{}];
  return branches.map((b) => {
    const required = [...baseReq, ...((b.required ?? []) as string[])];
    return {
      label: typeof b.title === 'string' ? b.title : human(required[required.length - 1] ?? 'query'),
      properties: { ...baseProps, ...((b.properties ?? {}) as Record<string, Schema>) },
      required,
    };
  });
}

/** The variant whose required fields the target has; the first one otherwise. */
export function activeVariant(variants: Variant[], value: Target): number {
  const i = variants.findIndex((v) => v.required.length > 0 && v.required.every((k) => value[k] !== undefined));
  return Math.max(0, i);
}

/**
 * A form for one query target, built from the datasource plugin's querySchema: SQL and PromQL
 * get code editors, enums a select, booleans a checkbox, numbers and lists their own inputs.
 * With no schema properties it falls back to the target as JSON. Fires `value-change`.
 */
export class TesseraQueryForm extends LitElement {
  static override properties = {
    schema: { attribute: false },
    value: { attribute: false },
    tables: { attribute: false },
    variables: { attribute: false },
    jsonError: { state: true },
  };

  declare schema: Schema;
  declare value: Target;
  declare tables: SqlTable[];
  declare variables: string[];
  declare jsonError: string;

  constructor() {
    super();
    this.schema = {};
    this.value = { refId: 'A' };
    this.tables = [];
    this.variables = [];
    this.jsonError = '';
  }

  static override styles = [controlStyles, css`
    :host { display: grid; gap: 10px; }
    .variants { display: flex; gap: 8px; flex-wrap: wrap; }
    label.f { display: grid; gap: 4px; font-size: 12px; color: var(--tsr-text-muted); }
    label.check { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--tsr-text); }
    .row { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; align-items: end; }
    input:not([type='checkbox']), select { width: 100%; box-sizing: border-box; }
    textarea { width: 100%; box-sizing: border-box; min-height: 80px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.5; }
    .req { color: var(--tsr-critical); }
    .err { font-size: 12px; color: var(--tsr-critical); }
  `];

  private set(next: Target) {
    this.value = next;
    this.dispatchEvent(new CustomEvent('value-change', { detail: next }));
  }

  private setField(key: string, v: unknown) {
    const next: Target = { ...this.value };
    if (v === undefined || v === '') delete next[key];
    else next[key] = v;
    this.set(next);
  }

  /** Switching query kind keeps only the fields the new kind has. */
  private switchTo(v: Variant) {
    const next: Target = { refId: this.value.refId };
    for (const k of Object.keys(v.properties)) if (this.value[k] !== undefined) next[k] = this.value[k];
    this.set(next);
  }

  private field(key: string, s: Schema, required: boolean) {
    const value = this.value[key];
    const title = typeof s.title === 'string' ? s.title : s.format === 'sql' ? 'SQL' : s.format === 'promql' ? 'PromQL' : human(key);
    const label = html`<span>${title}${required ? html`<span class="req" aria-hidden="true"> *</span>` : nothing}</span>`;
    if (Array.isArray(s.enum)) {
      return html`<label class="f">${label}
        <select @change=${(e: Event) => this.setField(key, (e.target as HTMLSelectElement).value || undefined)}>
          ${required ? nothing : html`<option value="" ?selected=${value === undefined}>(none)</option>`}
          ${(s.enum as unknown[]).map((o) => html`<option value=${String(o)} ?selected=${value === o}>${String(o)}</option>`)}
        </select>
      </label>`;
    }
    if (s.type === 'boolean') {
      return html`<label class="check">
        <input type="checkbox" .checked=${value === true} @change=${(e: Event) => this.setField(key, (e.target as HTMLInputElement).checked || undefined)} />
        ${title}
      </label>`;
    }
    if (s.type === 'integer' || s.type === 'number') {
      return html`<label class="f">${label}
        <input type="number" step=${s.type === 'integer' ? '1' : 'any'} min=${s.minimum ?? nothing} max=${s.maximum ?? nothing} .value=${value === undefined ? '' : String(value)}
          @input=${(e: Event) => {
            const raw = (e.target as HTMLInputElement).value;
            this.setField(key, raw === '' ? undefined : Number(raw));
          }} />
      </label>`;
    }
    if (s.type === 'array') {
      return html`<label class="f">${label} (comma separated)
        <input .value=${Array.isArray(value) ? value.join(', ') : ''}
          @input=${(e: Event) => {
            const parts = (e.target as HTMLInputElement).value.split(',').map((x) => x.trim()).filter(Boolean);
            this.setField(key, parts.length ? parts : undefined);
          }} />
      </label>`;
    }
    if (s.format === 'sql') {
      return html`<div class="f">
        <tessera-sql-input .label=${title} .value=${typeof value === 'string' ? value : ''} .tables=${this.tables} .variables=${this.variables}
          @value-change=${(e: CustomEvent<string>) => this.setField(key, e.detail)}></tessera-sql-input>
      </div>`;
    }
    if (s.format === 'promql') {
      return html`<label class="f">${label}
        <textarea spellcheck="false" .value=${typeof value === 'string' ? value : ''} @input=${(e: Event) => this.setField(key, (e.target as HTMLTextAreaElement).value)}></textarea>
      </label>`;
    }
    return html`<label class="f">${label}
      <input .value=${typeof value === 'string' ? value : ''} @input=${(e: Event) => this.setField(key, (e.target as HTMLInputElement).value)} />
    </label>`;
  }

  private json() {
    const { refId, ...rest } = this.value;
    return html`<label class="f">Query (JSON)
      <textarea spellcheck="false" .value=${JSON.stringify(rest, null, 2)}
        @change=${(e: Event) => {
          try {
            const parsed: unknown = JSON.parse((e.target as HTMLTextAreaElement).value || '{}');
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Must be a JSON object');
            this.jsonError = '';
            this.set({ ...(parsed as Record<string, unknown>), refId });
          } catch (err) {
            this.jsonError = err instanceof Error ? err.message : String(err);
          }
        }}></textarea>
      ${this.jsonError ? html`<span class="err">${this.jsonError}</span>` : nothing}
    </label>`;
  }

  override render() {
    const variants = variantsOf(this.schema);
    const i = activeVariant(variants, this.value);
    const v = variants[i]!;
    const keys = Object.keys(v.properties);
    if (!keys.length) return this.json();
    // Code editors take the full width; the small fields share rows.
    const isCode = (k: string) => v.properties[k]!.format === 'sql' || v.properties[k]!.format === 'promql';
    return html`
      ${variants.length > 1
        ? html`<div class="variants" role="group" aria-label="Query kind">
            ${variants.map((x, j) => html`<button type="button" aria-pressed=${j === i ? 'true' : 'false'} @click=${() => j !== i && this.switchTo(x)}>${x.label}</button>`)}
          </div>`
        : nothing}
      ${keys.filter(isCode).map((k) => this.field(k, v.properties[k]!, v.required.includes(k)))}
      ${keys.some((k) => !isCode(k))
        ? html`<div class="row">${keys.filter((k) => !isCode(k)).map((k) => this.field(k, v.properties[k]!, v.required.includes(k)))}</div>`
        : nothing}
    `;
  }
}

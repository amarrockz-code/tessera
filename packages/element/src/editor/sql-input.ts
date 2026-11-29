import { LitElement, css, html, nothing } from 'lit';
import { controlStyles } from '../theme.js';
import { suggest, type SqlTable, type Suggestion } from './sql-complete.js';

const MIRRORED = [
  'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'textIndent',
] as const;

/** Pixel position of the caret inside a textarea, from a hidden copy of its text. */
function caretPoint(ta: HTMLTextAreaElement, pos: number): { x: number; y: number } {
  const cs = getComputedStyle(ta);
  const div = document.createElement('div');
  for (const p of MIRRORED) div.style[p] = cs[p];
  div.style.cssText += ';position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;top:0;left:0';
  div.textContent = ta.value.slice(0, pos);
  const mark = document.createElement('span');
  mark.textContent = '​';
  div.append(mark);
  ta.parentNode!.append(div);
  const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
  const point = { x: mark.offsetLeft - ta.scrollLeft, y: mark.offsetTop - ta.scrollTop + line };
  div.remove();
  return point;
}

const KIND_MARK: Record<Suggestion['kind'], string> = { table: 'T', column: 'C', keyword: 'K', variable: '$', macro: 'ƒ' };

/**
 * A SQL text area with autocomplete. Suggestions appear while typing; Ctrl+Space asks for them;
 * Up/Down choose, Enter or Tab insert, Escape closes. Ctrl+Enter fires `run`.
 * Fires `value-change` with the new text.
 */
export class TesseraSqlInput extends LitElement {
  static override properties = {
    value: { type: String },
    label: { type: String },
    tables: { attribute: false },
    variables: { attribute: false },
    items: { state: true },
    active: { state: true },
    at: { state: true },
  };

  declare value: string;
  declare label: string;
  declare tables: SqlTable[];
  declare variables: string[];
  declare items: Suggestion[];
  declare active: number;
  declare at: { x: number; y: number };
  private from = 0;

  constructor() {
    super();
    this.value = '';
    this.label = 'SQL';
    this.tables = [];
    this.variables = [];
    this.items = [];
    this.active = 0;
    this.at = { x: 0, y: 0 };
  }

  static override styles = [controlStyles, css`
    :host { display: block; position: relative; }
    textarea {
      display: block; width: 100%; box-sizing: border-box; min-height: 120px; resize: vertical;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13px; line-height: 1.5;
      padding: 10px 12px; white-space: pre-wrap;
    }
    ul {
      position: absolute; z-index: 20; margin: 0; padding: 6px; list-style: none;
      min-width: 220px; max-width: 360px; max-height: 220px; overflow: auto;
      background: var(--tsr-panel-bg); border-radius: var(--tsr-control-radius); box-shadow: var(--tsr-panel-shadow);
      font-size: 13px;
    }
    li { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 6px; cursor: pointer; white-space: nowrap; }
    li[aria-selected='true'] { background: var(--tsr-grid); color: var(--tsr-accent); }
    .kind { flex: none; width: 16px; text-align: center; font-size: 11px; font-weight: 700; color: var(--tsr-text-muted); }
    .label { overflow: hidden; text-overflow: ellipsis; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    small { margin-left: auto; padding-left: 12px; color: var(--tsr-text-muted); overflow: hidden; text-overflow: ellipsis; }
  `];

  private get area() {
    return this.renderRoot.querySelector('textarea')!;
  }

  private refresh(explicit = false) {
    const ta = this.area;
    if (ta.selectionStart !== ta.selectionEnd) return this.close();
    const { from, items } = suggest(ta.value, ta.selectionStart, this.tables, this.variables, explicit);
    this.from = from;
    this.items = items;
    this.active = 0;
    if (items.length) this.at = caretPoint(ta, from);
  }

  private close() {
    this.items = [];
  }

  /** Table names can arrive after typing started: suggest again if the box still has focus. */
  override updated(changed: Map<string, unknown>) {
    if (changed.has('tables') && changed.get('tables') !== undefined && this.shadowRoot?.activeElement === this.area) this.refresh();
  }

  private emit(value: string) {
    this.value = value;
    this.dispatchEvent(new CustomEvent('value-change', { detail: value }));
  }

  private accept(i: number) {
    const item = this.items[i];
    if (!item) return;
    const ta = this.area;
    const end = ta.selectionStart;
    ta.setRangeText(item.insert, this.from, end, 'end');
    const caret = ta.selectionStart - (item.caretBack ?? 0);
    ta.setSelectionRange(caret, caret);
    this.close();
    this.emit(ta.value);
    ta.focus();
  }

  private onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      this.close();
      this.dispatchEvent(new CustomEvent('run', { bubbles: true, composed: true }));
      return;
    }
    if (e.ctrlKey && e.key === ' ') {
      e.preventDefault();
      this.refresh(true);
      return;
    }
    if (!this.items.length) return;
    const n = this.items.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      this.active = (this.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      void this.updateComplete.then(() => this.renderRoot.querySelector('li[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }));
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      this.accept(this.active);
    } else if (e.key === 'Escape') {
      // Close the list, not the dialog around it.
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  }

  override render() {
    const open = this.items.length > 0;
    return html`
      <textarea
        spellcheck="false"
        aria-label=${this.label}
        aria-autocomplete="list"
        aria-expanded=${open ? 'true' : 'false'}
        aria-controls="suggestions"
        .value=${this.value}
        @input=${(e: Event) => {
          this.emit((e.target as HTMLTextAreaElement).value);
          this.refresh();
        }}
        @keydown=${this.onKey}
        @click=${() => this.close()}
        @blur=${() => this.close()}
      ></textarea>
      ${open
        ? html`<ul id="suggestions" role="listbox" aria-label="Suggestions" style="left: ${Math.max(0, this.at.x)}px; top: ${this.at.y + 4}px">
            ${this.items.map(
              (it, i) => html`<li
                role="option"
                aria-selected=${i === this.active ? 'true' : 'false'}
                @mousedown=${(e: Event) => {
                  e.preventDefault(); // keep focus in the text area
                  this.accept(i);
                }}
              >
                <span class="kind" title=${it.kind}>${KIND_MARK[it.kind]}</span><span class="label">${it.label}</span>${it.detail ? html`<small>${it.detail}</small>` : nothing}
              </li>`,
            )}
          </ul>`
        : nothing}
    `;
  }
}

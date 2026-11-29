import { LitElement, css, html } from 'lit';
import { message, type SessionUser } from './api.js';
import { controls } from './styles.js';

/**
 * Admins add, edit and test datasources with the element's datasource admin (from its editor chunk).
 * Secrets are sealed with TESSERA_SECRET_KEYS, so without it the page says how to set it.
 */
export class TesseraDatasourcesPage extends LitElement {
  static override properties = {
    me: { attribute: false },
    enabled: { type: Boolean },
    ready: { state: true },
    error: { state: true },
  };
  declare me: SessionUser;
  declare enabled: boolean;
  declare ready: boolean;
  declare error: string;

  constructor() {
    super();
    this.enabled = false;
    this.ready = false;
    this.error = '';
  }

  static override styles = [controls, css`
    :host { display: grid; gap: 16px; max-width: 1100px; }
    .card { display: grid; gap: 12px; max-width: 720px; }
    pre { margin: 0; padding: 12px 14px; border-radius: var(--tessera-control-radius); box-shadow: var(--tessera-inset-shadow); overflow-x: auto; font-size: 13px; }
    code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    if (this.me.role === 'admin' && this.enabled) {
      import('@tesserajs/element')
        .then((m) => m.loadEditor())
        .then(() => (this.ready = true))
        .catch((err: unknown) => (this.error = message(err)));
    }
  }

  override render() {
    if (this.me.role !== 'admin') return html`<div class="card"><p>Only admins manage datasources.</p></div>`;
    if (!this.enabled) {
      return html`<h1>Datasources</h1>
        <div class="card">
          <h2>Set a secret key first</h2>
          <p>Datasource passwords are stored encrypted, so the server needs a key. Make one, add it to the
            app's environment file, then restart the app:</p>
          <pre><code>tessera-app gen-key
# in the environment file:
TESSERA_SECRET_KEYS=k1:&lt;the key&gt;</code></pre>
          <p class="muted">Keep the key like a password and back it up: without it, saved datasource passwords can't be read.</p>
        </div>`;
    }
    if (this.error) return html`<p class="error" role="alert">Could not load the datasource editor: ${this.error}</p>`;
    return this.ready ? html`<tessera-datasource-admin api="/tessera" inline></tessera-datasource-admin>` : html``;
  }
}

if (!customElements.get('tessera-datasources-page')) customElements.define('tessera-datasources-page', TesseraDatasourcesPage);

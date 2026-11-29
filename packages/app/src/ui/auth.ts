import { LitElement, css, html, nothing } from 'lit';
import { post, type SessionUser } from './api.js';
import { controls } from './styles.js';

const fields = (form: HTMLFormElement) => Object.fromEntries(new FormData(form)) as Record<string, string>;

/** A form that disables its button while it waits and shows the server's message on failure. */
export abstract class FormPage extends LitElement {
  static override properties = { busy: { state: true }, error: { state: true } };
  declare busy: boolean;
  declare error: string;

  constructor() {
    super();
    this.busy = false;
    this.error = '';
  }

  protected async run(e: Event, fn: (values: Record<string, string>, form: HTMLFormElement) => Promise<void>) {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    this.busy = true;
    this.error = '';
    try {
      await fn(fields(form), form);
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
    } finally {
      this.busy = false;
    }
  }

  protected errorLine() {
    return html`<p class="error" role="alert">${this.error || nothing}</p>`;
  }

  protected signedIn(user: SessionUser) {
    this.dispatchEvent(new CustomEvent('signed-in', { detail: user, bubbles: true, composed: true }));
  }
}

const authStyles = [controls, css`
  :host { display: grid; place-items: center; min-height: 100vh; padding: 24px; box-sizing: border-box; }
  .card { width: min(400px, 100%); box-sizing: border-box; display: grid; gap: 20px; }
  .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; color: var(--tessera-accent); }
  .brand img { width: 28px; height: 28px; }
  button.primary { justify-self: stretch; padding: 11px; }
`];

const brand = html`<div class="brand"><img src="/icon.svg" alt="" />Tessera</div>`;

export class TesseraSetupPage extends FormPage {
  static override styles = authStyles;

  override render() {
    return html`<div class="card">
      ${brand}
      <h1>Set up Tessera</h1>
      <p class="muted">Create the first admin account. The setup code is printed in the server log when the app starts.</p>
      <form @submit=${(e: Event) => this.run(e, async (v) => {
        if (v.password !== v.confirm) throw new Error('The two passwords are different');
        const out = await post<{ user: SessionUser }>('/api/setup', { code: v.code, name: v.name, email: v.email, password: v.password });
        this.signedIn(out.user);
      })}>
        <label>Setup code<input name="code" required autocomplete="off" spellcheck="false" placeholder="ABCD-EFGH" /></label>
        <label>Your name<input name="name" required autocomplete="name" /></label>
        <label>Email<input name="email" type="email" required autocomplete="email" /></label>
        <label>Password <small>At least 10 characters</small><input name="password" type="password" required minlength="10" autocomplete="new-password" /></label>
        <label>Password again<input name="confirm" type="password" required minlength="10" autocomplete="new-password" /></label>
        ${this.errorLine()}
        <button class="primary" ?disabled=${this.busy}>Create admin account</button>
      </form>
    </div>`;
  }
}

export class TesseraLoginPage extends FormPage {
  static override styles = authStyles;

  override render() {
    return html`<div class="card">
      ${brand}
      <h1>Sign in</h1>
      <form @submit=${(e: Event) => this.run(e, async (v) => {
        const out = await post<{ user: SessionUser }>('/api/login', { email: v.email, password: v.password });
        this.signedIn(out.user);
      })}>
        <label>Email<input name="email" type="email" required autocomplete="username" /></label>
        <label>Password<input name="password" type="password" required autocomplete="current-password" /></label>
        ${this.errorLine()}
        <button class="primary" ?disabled=${this.busy}>Sign in</button>
      </form>
    </div>`;
  }
}

export class TesseraProfilePage extends FormPage {
  static override properties = { ...FormPage.properties, user: { attribute: false }, done: { state: true } };
  declare user: SessionUser;
  declare done: boolean;

  constructor() {
    super();
    this.done = false;
  }

  static override styles = [controls, css`
    .card { max-width: 440px; display: grid; gap: 20px; }
    dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
    dt { color: var(--tessera-text-muted); }
    dd { margin: 0; }
    button.primary { justify-self: start; }
  `];

  override render() {
    return html`<div class="card">
      <h1>Your account</h1>
      <dl>
        <dt>Name</dt><dd>${this.user.name}</dd>
        <dt>Email</dt><dd>${this.user.email}</dd>
        <dt>Role</dt><dd>${this.user.role}</dd>
      </dl>
      <h2>Change password</h2>
      <form @submit=${(e: Event) => this.run(e, async (v, form) => {
        this.done = false;
        if (v.next !== v.confirm) throw new Error('The two new passwords are different');
        await post('/api/password', { current: v.current, next: v.next });
        form.reset();
        this.done = true;
      })}>
        <label>Current password<input name="current" type="password" required autocomplete="current-password" /></label>
        <label>New password <small>At least 10 characters</small><input name="next" type="password" required minlength="10" autocomplete="new-password" /></label>
        <label>New password again<input name="confirm" type="password" required minlength="10" autocomplete="new-password" /></label>
        ${this.errorLine()}
        ${this.done ? html`<p class="ok" role="status">Password changed. Your other sessions are signed out.</p>` : nothing}
        <button class="primary" ?disabled=${this.busy}>Change password</button>
      </form>
    </div>`;
  }
}


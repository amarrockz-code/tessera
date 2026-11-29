import { LitElement, css, html, nothing, type TemplateResult } from 'lit';

/** The signed-in user, as /api/session returns it. */
interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: 'viewer' | 'editor' | 'admin';
}

interface Session {
  user: SessionUser | null;
  setupNeeded: boolean;
  datasources: boolean;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const out = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? `Request failed (${res.status})`);
  return out;
}

const fields = (form: HTMLFormElement) => Object.fromEntries(new FormData(form)) as Record<string, string>;

/** Raised buttons, inset fields: the element's look, from the --tessera-* values in app.css. */
const controls = css`
  input, button {
    font: inherit; color: var(--tessera-text); background: var(--tessera-panel-bg);
    border: 0; border-radius: var(--tessera-control-radius); padding: 9px 14px; outline: none;
  }
  input { box-shadow: var(--tessera-inset-shadow); width: 100%; box-sizing: border-box; }
  button { box-shadow: var(--tessera-raised-shadow); cursor: pointer; transition: box-shadow 0.15s ease, color 0.15s ease; }
  button:hover { color: var(--tessera-accent); }
  button:active { box-shadow: var(--tessera-inset-shadow); }
  button:disabled { cursor: default; opacity: 0.55; }
  button.primary { color: var(--tessera-panel-bg); background: var(--tessera-accent); font-weight: 600; }
  button.primary:hover { color: var(--tessera-panel-bg); filter: brightness(1.08); }
  button.link { box-shadow: none; padding: 6px 10px; }
  :is(input, button, a):focus-visible { outline: 2px solid var(--tessera-accent); outline-offset: 2px; }
  label { display: grid; gap: 6px; font-weight: 600; font-size: 13px; }
  label small { font-weight: 400; color: var(--tessera-text-muted); }
  form { display: grid; gap: 16px; }
  .error { color: var(--tessera-critical); margin: 0; }
  .ok { color: var(--tessera-good); margin: 0; }
  .card { background: var(--tessera-panel-bg); border-radius: var(--tessera-radius); box-shadow: var(--tessera-panel-shadow); padding: 28px; }
  h1, h2 { margin: 0; line-height: 1.25; }
  h1 { font-size: 22px; }
  h2 { font-size: 17px; }
  p { margin: 0; }
  .muted { color: var(--tessera-text-muted); }
`;

/** A form that disables its button while it waits and shows the server's message on failure. */
abstract class FormPage extends LitElement {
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

/** The app: setup or sign-in, then the signed-in layout with a page per path. */
export class TesseraApp extends LitElement {
  static override properties = { session: { state: true }, path: { state: true }, failed: { state: true } };
  declare session: Session | undefined;
  declare path: string;
  declare failed: string;

  constructor() {
    super();
    this.session = undefined;
    this.path = location.pathname;
    this.failed = '';
    this.addEventListener('signed-in', (e) => {
      if (this.session) this.session = { ...this.session, user: (e as CustomEvent<SessionUser>).detail, setupNeeded: false };
    });
    window.addEventListener('popstate', () => (this.path = location.pathname));
  }

  static override styles = [controls, css`
    :host { display: block; min-height: 100vh; }
    header {
      display: flex; align-items: center; gap: 16px; padding: 14px 24px;
    }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; color: var(--tessera-accent); text-decoration: none; }
    .brand img { width: 26px; height: 26px; }
    .spacer { flex: 1; }
    nav a { color: var(--tessera-text); text-decoration: none; padding: 6px 10px; border-radius: var(--tessera-control-radius); }
    nav a[aria-current='page'] { box-shadow: var(--tessera-inset-shadow); color: var(--tessera-accent); }
    main { padding: 12px 24px 40px; }
    .center { display: grid; place-items: center; min-height: 60vh; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  private async load() {
    try {
      const res = await fetch('/api/session', { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`The server answered ${res.status}`);
      this.session = (await res.json()) as Session;
    } catch (err) {
      this.failed = err instanceof Error ? err.message : String(err);
    }
  }

  private go(e: Event, to: string) {
    e.preventDefault();
    if (to !== location.pathname) history.pushState(null, '', to);
    this.path = to;
  }

  private async signOut() {
    await post('/api/logout', {}).catch(() => {});
    history.replaceState(null, '', '/');
    this.path = '/';
    if (this.session) this.session = { ...this.session, user: null };
  }

  private toggleTheme() {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('tessera-theme', next);
    } catch {
      // private mode: the choice lasts for this page only
    }
    this.requestUpdate();
  }

  private link(to: string, label: string): TemplateResult {
    const current = to === '/' ? this.path === '/' : this.path.startsWith(to);
    return html`<a href=${to} aria-current=${current ? 'page' : 'false'} @click=${(e: Event) => this.go(e, to)}>${label}</a>`;
  }

  private page(user: SessionUser): TemplateResult {
    if (this.path === '/profile') return html`<tessera-profile-page .user=${user}></tessera-profile-page>`;
    return html`<div class="card"><h1>Welcome, ${user.name}</h1></div>`;
  }

  override render() {
    if (this.failed) return html`<div class="center"><p class="error" role="alert">Tessera could not load: ${this.failed}</p></div>`;
    const s = this.session;
    if (!s) return nothing;
    if (s.setupNeeded && !s.user) return html`<tessera-setup-page></tessera-setup-page>`;
    if (!s.user) return html`<tessera-login-page></tessera-login-page>`;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    return html`
      <header>
        <a class="brand" href="/" @click=${(e: Event) => this.go(e, '/')}><img src="/icon.svg" alt="" />Tessera</a>
        <nav aria-label="Main">${this.link('/', 'Home')}</nav>
        <span class="spacer"></span>
        <button class="link" @click=${this.toggleTheme} aria-label=${dark ? 'Use light theme' : 'Use dark theme'}>${dark ? 'Light' : 'Dark'}</button>
        <nav aria-label="Account">${this.link('/profile', s.user.name)}</nav>
        <button class="link" @click=${this.signOut}>Sign out</button>
      </header>
      <main>${this.page(s.user)}</main>
    `;
  }
}

const define = (name: string, el: CustomElementConstructor) => customElements.get(name) || customElements.define(name, el);
define('tessera-setup-page', TesseraSetupPage);
define('tessera-login-page', TesseraLoginPage);
define('tessera-profile-page', TesseraProfilePage);
define('tessera-app', TesseraApp);

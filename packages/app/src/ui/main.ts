import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { post, type Session, type SessionUser } from './api.js';
import { TesseraLoginPage, TesseraProfilePage, TesseraSetupPage } from './auth.js';
import { TesseraHomePage } from './home.js';
import { controls } from './styles.js';

/** Pages loaded on first visit: the dashboard page brings the element (and ECharts) with it. */
const lazy: Record<string, () => Promise<unknown>> = {
  dashboard: () => import('./dashboard-page.js'),
  users: () => import('./users-page.js'),
  datasources: () => import('./datasources-page.js'),
};

/** The app: setup or sign-in, then the signed-in layout with a page per path. */
export class TesseraApp extends LitElement {
  static override properties = {
    session: { state: true },
    path: { state: true },
    query: { state: true },
    failed: { state: true },
    loaded: { state: true },
    menuOpen: { state: true },
  };
  declare session: Session | undefined;
  declare path: string;
  declare query: string;
  declare failed: string;
  declare loaded: Set<string>;
  declare menuOpen: boolean;

  constructor() {
    super();
    this.session = undefined;
    this.path = location.pathname;
    this.query = new URLSearchParams(location.search).get('q') ?? '';
    this.failed = '';
    this.loaded = new Set();
    this.menuOpen = false;
    this.addEventListener('signed-in', (e) => {
      if (this.session) this.session = { ...this.session, user: (e as CustomEvent<SessionUser>).detail, setupNeeded: false };
    });
    this.addEventListener('navigate', (e) => {
      const { to, replace } = (e as CustomEvent<{ to: string; replace: boolean }>).detail;
      this.go(to, replace);
    });
    // Same-origin links anywhere in the app, also inside pages' shadow roots, move without a reload.
    this.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = e.composedPath().find((n): n is HTMLAnchorElement => n instanceof HTMLAnchorElement);
      if (!a || a.target || a.hasAttribute('download') || a.origin !== location.origin) return;
      e.preventDefault();
      this.go(a.pathname + a.search);
    });
    window.addEventListener('popstate', () => {
      this.path = location.pathname;
      this.query = new URLSearchParams(location.search).get('q') ?? '';
    });
  }

  static override styles = [controls, css`
    :host { display: grid; grid-template-columns: 220px 1fr; grid-template-rows: auto 1fr; min-height: 100vh; }
    header { grid-column: 1 / -1; display: flex; align-items: center; gap: 14px; padding: 14px 24px; }
    .brand { display: flex; align-items: center; gap: 10px; font-weight: 700; color: var(--tessera-accent); text-decoration: none; min-width: 172px; }
    .brand img { width: 26px; height: 26px; }
    .search { flex: 1; max-width: 420px; }
    .menu-toggle { display: none; }
    aside { padding: 8px 16px 24px 24px; }
    nav.main { display: grid; gap: 6px; position: sticky; top: 12px; }
    nav.main a { color: var(--tessera-text); text-decoration: none; padding: 9px 14px; border-radius: var(--tessera-control-radius); }
    nav.main a:hover { color: var(--tessera-accent); }
    nav.main a[aria-current='page'] { box-shadow: var(--tessera-inset-shadow); color: var(--tessera-accent); font-weight: 600; }
    main { padding: 8px 24px 40px 8px; min-width: 0; }
    .center { display: grid; place-items: center; min-height: 60vh; grid-column: 1 / -1; }
    .who { color: var(--tessera-text); text-decoration: none; }
    .who:hover { color: var(--tessera-accent); }
    @media (max-width: 800px) {
      :host { grid-template-columns: 1fr; grid-template-rows: auto auto 1fr; }
      header { flex-wrap: wrap; padding: 12px 16px; }
      .brand { min-width: 0; }
      .search { order: 10; flex-basis: 100%; max-width: none; }
      .menu-toggle { display: inline-block; }
      .who { display: none; } /* "Your account" is in the menu */
      aside { display: none; padding: 0 16px 8px; }
      aside.open { display: block; }
      main { padding: 8px 16px 32px; }
    }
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

  private go(to: string, replace = false) {
    if (to !== location.pathname + location.search) {
      if (replace) history.replaceState(null, '', to);
      else history.pushState(null, '', to);
    }
    this.path = location.pathname;
    this.query = new URLSearchParams(location.search).get('q') ?? '';
    this.menuOpen = false;
    window.scrollTo(0, 0);
  }

  private search(e: Event) {
    const q = (e.target as HTMLInputElement).value;
    this.query = q;
    const to = q.trim() ? `/?q=${encodeURIComponent(q)}` : '/';
    if (this.path === '/') history.replaceState(null, '', to);
    else this.go(to);
  }

  private async signOut() {
    await post('/api/logout').catch(() => {});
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

  private link(to: string, label: string, current: boolean): TemplateResult {
    return html`<a href=${to} aria-current=${current ? 'page' : 'false'}>${label}</a>`;
  }

  /** Renders a lazily loaded page once its module has arrived. */
  private needs(name: string): boolean {
    if (this.loaded.has(name)) return true;
    void lazy[name]!().then(() => (this.loaded = new Set([...this.loaded, name])));
    return false;
  }

  private page(user: SessionUser): TemplateResult | typeof nothing {
    const p = this.path;
    if (p === '/') return html`<tessera-home-page .user=${user} .query=${this.query}></tessera-home-page>`;
    const d = /^\/d\/([A-Za-z0-9_-]{1,64})$/.exec(p);
    if (d) return this.needs('dashboard') ? html`<tessera-dashboard-page .user=${user} .uid=${d[1]!}></tessera-dashboard-page>` : nothing;
    if (p === '/users') return this.needs('users') ? html`<tessera-users-page .me=${user}></tessera-users-page>` : nothing;
    if (p === '/datasources') {
      return this.needs('datasources')
        ? html`<tessera-datasources-page .me=${user} ?enabled=${this.session?.datasources ?? false}></tessera-datasources-page>`
        : nothing;
    }
    if (p === '/profile') return html`<tessera-profile-page .user=${user}></tessera-profile-page>`;
    return html`<div class="card"><h1>Page not found</h1><p class="muted"><a href="/">Back to dashboards</a></p></div>`;
  }

  override render() {
    if (this.failed) return html`<div class="center"><p class="error" role="alert">Tessera could not load: ${this.failed}</p></div>`;
    const s = this.session;
    if (!s) return nothing;
    if (s.setupNeeded && !s.user) return html`<div class="center"><tessera-setup-page></tessera-setup-page></div>`;
    if (!s.user) return html`<div class="center"><tessera-login-page></tessera-login-page></div>`;
    const user = s.user;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const onDashboards = this.path === '/' || this.path.startsWith('/d/');
    return html`
      <header>
        <button class="link menu-toggle" aria-expanded=${this.menuOpen ? 'true' : 'false'} aria-controls="menu"
          @click=${() => (this.menuOpen = !this.menuOpen)}>Menu</button>
        <a class="brand" href="/"><img src="/icon.svg" alt="" />Tessera</a>
        <input class="search" type="search" placeholder="Search dashboards" aria-label="Search dashboards" .value=${this.query} @input=${this.search} />
        <span class="spacer"></span>
        <button class="link" @click=${this.toggleTheme} aria-label=${dark ? 'Use light theme' : 'Use dark theme'}>${dark ? 'Light' : 'Dark'}</button>
        <a class="who" href="/profile" aria-current=${this.path === '/profile' ? 'page' : 'false'}>${user.name}</a>
        <button class="link" @click=${this.signOut}>Sign out</button>
      </header>
      <aside id="menu" class=${this.menuOpen ? 'open' : ''}>
        <nav class="main" aria-label="Main">
          ${this.link('/', 'Dashboards', onDashboards)}
          ${user.role === 'admin' ? this.link('/datasources', 'Datasources', this.path === '/datasources') : nothing}
          ${user.role === 'admin' ? this.link('/users', 'Users', this.path === '/users') : nothing}
          ${this.link('/profile', 'Your account', this.path === '/profile')}
        </nav>
      </aside>
      <main>${this.page(user)}</main>
    `;
  }
}

const define = (name: string, el: CustomElementConstructor) => customElements.get(name) || customElements.define(name, el);
define('tessera-setup-page', TesseraSetupPage);
define('tessera-login-page', TesseraLoginPage);
define('tessera-profile-page', TesseraProfilePage);
define('tessera-home-page', TesseraHomePage);
define('tessera-app', TesseraApp);

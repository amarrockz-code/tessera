import { LitElement, css, html, nothing, type TemplateResult } from 'lit';
import { get, message, post, randomPassword, request, type SessionUser } from './api.js';
import { controls, dialogStyles, openDialogs } from './styles.js';

interface UserRow extends SessionUser {
  disabled: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

type Dialog = { kind: 'add' } | { kind: 'reset'; user: UserRow };

const ROLE_HELP: Record<SessionUser['role'], string> = {
  viewer: 'views dashboards shared with them',
  editor: 'also builds and edits every dashboard',
  admin: 'also manages users and datasources',
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

/** Admins add people, change roles, reset passwords and turn accounts off. */
export class TesseraUsersPage extends LitElement {
  static override properties = {
    me: { attribute: false },
    users: { state: true },
    dialog: { state: true },
    error: { state: true },
    dialogError: { state: true },
    notice: { state: true },
    password: { state: true },
    busy: { state: true },
  };
  declare me: SessionUser;
  declare users: UserRow[] | undefined;
  declare dialog: Dialog | null;
  declare error: string;
  declare dialogError: string;
  declare notice: string;
  declare password: string;
  declare busy: boolean;

  constructor() {
    super();
    this.dialog = null;
    this.error = '';
    this.dialogError = '';
    this.notice = '';
    this.password = '';
    this.busy = false;
  }

  static override styles = [controls, dialogStyles, css`
    :host { display: grid; gap: 20px; max-width: 1100px; }
    .card { padding: 8px 0; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 14px; }
    th, td { text-align: left; padding: 10px 16px; border-bottom: 1px solid var(--tessera-border); vertical-align: middle; }
    th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--tessera-text-muted); font-weight: 600; }
    tr:last-child td { border-bottom: 0; }
    td select { width: auto; padding: 6px 10px; }
    .status-off { color: var(--tessera-critical); }
    .tools { display: flex; gap: 6px; justify-content: flex-end; }
    .pw { display: flex; gap: 8px; }
    .pw input { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
  `];

  override connectedCallback() {
    super.connectedCallback();
    void this.load();
  }

  override updated() {
    openDialogs(this.renderRoot);
  }

  private async load() {
    try {
      this.users = (await get<{ users: UserRow[] }>('/api/users')).users;
    } catch (err) {
      this.error = message(err);
    }
  }

  private async change(u: UserRow, change: { role?: string; disabled?: boolean }, done: string) {
    this.error = '';
    this.notice = '';
    try {
      await request('PATCH', `/api/users/${u.id}`, change);
      this.notice = done;
    } catch (err) {
      this.error = message(err);
    }
    await this.load();
  }

  private open(dialog: Dialog) {
    this.password = randomPassword();
    this.dialogError = '';
    this.dialog = dialog;
  }

  private close() {
    this.dialog = null;
  }

  private async act(e: Event, fn: (v: Record<string, string>) => Promise<string>) {
    e.preventDefault();
    this.busy = true;
    this.dialogError = '';
    try {
      this.notice = await fn(Object.fromEntries(new FormData(e.target as HTMLFormElement)) as Record<string, string>);
      this.error = '';
      this.close();
      await this.load();
    } catch (err) {
      this.dialogError = message(err);
    } finally {
      this.busy = false;
    }
  }

  private passwordField(): TemplateResult {
    return html`<label>Password <small>At least 10 characters. Share it with them; they can change it under their account.</small>
      <span class="pw">
        <input name="password" required minlength="10" autocomplete="off" spellcheck="false" .value=${this.password}
          @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)} />
        <button type="button" @click=${() => (this.password = randomPassword())}>New</button>
      </span>
    </label>`;
  }

  private renderDialog(): TemplateResult | typeof nothing {
    const d = this.dialog;
    if (!d) return nothing;
    const err = html`<p class="error" role="alert">${this.dialogError || nothing}</p>`;
    const buttons = (label: string) => html`<div class="actions">
      <button type="button" @click=${() => this.close()}>Cancel</button>
      <button class="primary" ?disabled=${this.busy}>${label}</button>
    </div>`;
    const body = d.kind === 'add'
      ? html`<h2>Add user</h2>
          <form @submit=${(e: Event) => this.act(e, async (v) => {
            await post('/api/users', { name: v.name, email: v.email, role: v.role, password: v.password });
            return `${v.name} can now sign in with ${v.email}.`;
          })}>
            <label>Name<input name="name" required maxlength="100" autocomplete="off" /></label>
            <label>Email<input name="email" type="email" required autocomplete="off" /></label>
            <label>Role<select name="role">
              ${(['viewer', 'editor', 'admin'] as const).map((r) => html`<option value=${r} ?selected=${r === 'viewer'}>${r}: ${ROLE_HELP[r]}</option>`)}
            </select></label>
            ${this.passwordField()}${err}${buttons('Add user')}
          </form>`
      : html`<h2>Reset password</h2>
          <form @submit=${(e: Event) => this.act(e, async (v) => {
            await post(`/api/users/${d.user.id}/password`, { password: v.password });
            return `New password set for ${d.user.name}; their other sessions are signed out.`;
          })}>
            <p>Set a new password for ${d.user.name} (${d.user.email}).</p>
            ${this.passwordField()}${err}${buttons('Set password')}
          </form>`;
    return html`<dialog aria-label=${d.kind === 'add' ? 'Add user' : 'Reset password'} @close=${() => this.close()}>${body}</dialog>`;
  }

  override render() {
    if (this.me.role !== 'admin') return html`<div class="card"><p>Only admins manage users.</p></div>`;
    return html`
      <div class="row"><h1>Users</h1><span class="spacer"></span>
        <button class="primary" @click=${() => this.open({ kind: 'add' })}>Add user</button></div>
      <p class="error" role="alert">${this.error || nothing}</p>
      ${this.notice ? html`<p class="ok" role="status">${this.notice}</p>` : nothing}
      ${this.users
        ? html`<div class="card"><table>
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Last sign-in</th><th aria-label="Actions"></th></tr></thead>
            <tbody>${this.users.map((u) => {
              const self = u.id === this.me.id;
              return html`<tr>
                <td>${u.name}${self ? html` <span class="muted">(you)</span>` : nothing}</td>
                <td>${u.email}</td>
                <td><select aria-label=${`Role of ${u.name}`} ?disabled=${self}
                  @change=${(e: Event) => this.change(u, { role: (e.target as HTMLSelectElement).value }, `${u.name} is now ${(e.target as HTMLSelectElement).value}.`)}>
                  ${(['viewer', 'editor', 'admin'] as const).map((r) => html`<option value=${r} ?selected=${r === u.role}>${r}</option>`)}
                </select></td>
                <td class=${u.disabled ? 'status-off' : ''}>${u.disabled ? 'Disabled' : 'Active'}</td>
                <td>${when(u.lastLoginAt)}</td>
                <td><span class="tools">
                  <button class="small" aria-label=${`Reset password of ${u.name}`} @click=${() => this.open({ kind: 'reset', user: u })}>Reset password</button>
                  ${self ? nothing : html`<button class="small ${u.disabled ? '' : 'danger'}" aria-label=${`${u.disabled ? 'Enable' : 'Disable'} ${u.name}`}
                    @click=${() => this.change(u, { disabled: !u.disabled }, u.disabled ? `${u.name} can sign in again.` : `${u.name} is signed out and can not sign in.`)}>
                    ${u.disabled ? 'Enable' : 'Disable'}</button>`}
                </span></td>
              </tr>`;
            })}</tbody>
          </table></div>`
        : nothing}
      ${this.renderDialog()}
    `;
  }
}

if (!customElements.get('tessera-users-page')) customElements.define('tessera-users-page', TesseraUsersPage);

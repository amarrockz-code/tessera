import http from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { createKeyring, generateSecretKey, nodeHandler, type DatasourcePlugin } from '@tesserajs/server';
import { createApp, type TesseraApp } from '@tesserajs/app';

/**
 * The standalone app in Chromium: first-run setup, sign-in, password change, the theme switch,
 * then users, folders, dashboards (URL state, settings, sharing) as an admin and as a viewer.
 * Needs the app's UI build (pnpm build), Playwright's Chromium and a live Postgres
 * (TESSERA_TEST_PG_URL, a throwaway schema); skipped when any is missing.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const url = process.env.TESSERA_TEST_PG_URL;
const chromiumPath = (() => {
  try {
    return chromium.executablePath();
  } catch {
    return '';
  }
})();
const ready = !!url && existsSync(path.join(root, 'packages/app/dist/ui/app.js')) && existsSync(chromiumPath);
const schema = `tessera_app_browser_${Math.random().toString(36).slice(2, 8)}`;

/** Answers SELECT <n> with n. */
const fakeSql: DatasourcePlugin<unknown, { rawSql?: string }> = {
  type: 'fakesql',
  configSchema: { type: 'object', properties: {} },
  querySchema: { type: 'object', required: ['rawSql'], properties: { rawSql: { type: 'string', format: 'sql' } } },
  secretFields: [],
  create: () => ({
    query: async (q) => [{ fields: [{ name: 'n', type: 'number', values: [Number(/SELECT (\d+)/.exec(q.rawSql ?? '')?.[1] ?? 0)] }] }],
    testConnection: async () => ({ ok: true, message: 'ok' }),
    dispose: async () => {},
  }),
};

/** A Grafana dashboard file: a SQL stat on a datasource named "Main DB", and a text panel. */
const GRAFANA = {
  uid: 'from-grafana', title: 'From Grafana', schemaVersion: 39, templating: { list: [] },
  panels: [
    { type: 'stat', title: 'Seven', gridPos: { x: 0, y: 0, w: 6, h: 4 }, datasource: 'Main DB', targets: [{ refId: 'A', rawSql: 'SELECT 7' }] },
    { type: 'text', title: 'Note', gridPos: { x: 6, y: 0, w: 6, h: 4 } },
  ],
};

/** A dashboard file to import: one stat panel and a single-choice variable. */
const KPIS = {
  uid: 'kpis', title: 'KPIs', schemaVersion: 1, time: { from: 'now-24h', to: 'now' },
  variables: [{ name: 'region', label: 'Region', type: 'custom', options: ['north', 'south'] }],
  panels: [{ id: 1, type: 'stat', title: 'Answer', datasource: 'db', gridPos: { x: 0, y: 0, w: 6, h: 3 }, targets: [{ refId: 'A', rawSql: 'SELECT 42' }] }],
  access: { viewers: [{ role: 'viewer' }] },
};

describe.skipIf(!ready)('standalone app (browser)', () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  let app: TesseraApp;
  let server: http.Server;
  let browser: Browser;
  let base = '';

  beforeAll(async () => {
    app = await createApp({ pool, schema, setupCode: 'ABCD-EFGH', keyring: createKeyring(`k1:${generateSecretKey()}`), plugins: [fakeSql], log: () => {} });
    const handler = nodeHandler(app);
    server = http.createServer((req, res) => void handler(req, res));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  });

  afterAll(async () => {
    await browser?.close();
    await new Promise((r) => server?.close(r));
    await app?.close();
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await pool.end();
  });

  it('sets up the first admin, signs out and in, and changes the password', async () => {
    const page = await browser.newPage({ colorScheme: 'light' });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // Chrome logs the wrong-code and wrong-password answers (403, 401) as failed loads; those are expected.
    page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));

    await page.goto(base);
    await page.getByRole('heading', { name: 'Set up Tessera' }).waitFor();
    await page.getByLabel('Setup code').fill('wrong-code');
    await page.getByLabel('Your name').fill('Ada Admin');
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByLabel(/^Password/).first().fill('correct horse battery');
    await page.getByLabel('Password again').fill('correct horse battery');
    await page.getByRole('button', { name: 'Create admin account' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('setup code is not right');

    await page.getByLabel('Setup code').fill('abcd-efgh');
    await page.getByRole('button', { name: 'Create admin account' }).click();
    await page.getByRole('heading', { name: 'Dashboards', exact: true }).waitFor();

    // A reload keeps the session (the cookie), and the theme switch flips and remembers.
    await page.reload();
    await page.getByRole('heading', { name: 'Dashboards', exact: true }).waitFor();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await page.getByRole('button', { name: 'Use dark theme' }).click();
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    await page.reload();
    await page.getByRole('button', { name: 'Use light theme' }).waitFor();
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(38, 43, 54)');

    // Profile: change the password.
    await page.getByRole('link', { name: 'Ada Admin' }).click();
    await page.getByRole('heading', { name: 'Your account' }).waitFor();
    expect(new URL(page.url()).pathname).toBe('/profile');
    await page.getByLabel('Current password').fill('correct horse battery');
    await page.getByLabel(/^New password/).first().fill('a brand new password');
    await page.getByLabel('New password again').fill('a brand new password');
    await page.getByRole('button', { name: 'Change password' }).click();
    await page.getByRole('status').filter({ hasText: 'Password changed' }).waitFor();

    // Sign out, then the old password fails and the new one works.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.getByLabel('Email').fill('ada@example.com');
    await page.getByLabel('Password').fill('correct horse battery');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect.poll(() => page.getByRole('alert').textContent()).toContain('Wrong email or password');
    await page.getByLabel('Password').fill('a brand new password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Dashboards', exact: true }).waitFor();

    expect(errors).toEqual([]);
    await page.close();
  });

  it('adds a user, arranges dashboards, keeps the view in the URL and shares a dashboard', async () => {
    const page = await browser.newPage({ colorScheme: 'light', viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(m.text()));
    const signIn = async (email: string, password: string) => {
      await page.goto(base);
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByRole('heading', { name: 'Dashboards', exact: true }).waitFor();
    };
    const menu = () => page.getByRole('navigation', { name: 'Main' });
    await signIn('ada@example.com', 'a brand new password');
    const res = await page.request.put(`${base}/tessera/datasources/db`, { headers: { origin: base }, data: { type: 'fakesql', name: 'DB', config: {} } });
    expect(res.ok()).toBe(true);

    // Users: an admin adds a viewer.
    await menu().getByRole('link', { name: 'Users' }).click();
    await page.getByRole('button', { name: 'Add user' }).click();
    const add = page.getByRole('dialog', { name: 'Add user' });
    await add.getByLabel('Name').fill('Vera Viewer');
    await add.getByLabel('Email').fill('vera@example.com');
    await add.getByLabel(/^Password/).fill('vera password 1');
    await add.getByRole('button', { name: 'Add user' }).click();
    await page.getByRole('status').filter({ hasText: 'Vera Viewer can now sign in' }).waitFor();
    expect(await page.getByRole('combobox', { name: 'Role of Ada Admin' }).isDisabled()).toBe(true);

    // Datasources: the element's admin, inline in the page.
    await menu().getByRole('link', { name: 'Datasources' }).click();
    const admin = page.getByRole('region', { name: 'Datasources' });
    await admin.getByText('fakesql · db').waitFor();
    expect(await admin.getByRole('button', { name: 'Close' }).count()).toBe(0);
    await admin.getByRole('button', { name: 'Add datasource' }).click();
    await admin.getByRole('button', { name: 'Test connection' }).click();
    await admin.getByText('ok', { exact: true }).waitFor();

    // Home: a folder, a new dashboard in it, and an imported one.
    await menu().getByRole('link', { name: 'Dashboards' }).click();
    await page.getByRole('button', { name: 'New folder' }).click();
    await page.getByRole('dialog').getByLabel('Title').fill('Sales');
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await page.getByRole('heading', { name: 'Sales', exact: true }).waitFor();
    await page.getByRole('button', { name: 'New dashboard' }).click();
    await page.getByRole('dialog').getByLabel('Title').fill('Revenue');
    await page.getByRole('dialog').getByLabel('Folder').selectOption({ label: 'Sales' });
    await page.getByRole('dialog').getByRole('button', { name: 'Create' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/d\/revenue-[a-z0-9]{4}$/);
    await page.getByRole('navigation', { name: 'Breadcrumb' }).filter({ hasText: 'Sales' }).waitFor();

    // Import a Tessera file: its datasource "db" exists here, so it is already chosen.
    await menu().getByRole('link', { name: 'Dashboards' }).click();
    await page.getByRole('button', { name: 'Import' }).click();
    const imp = page.getByRole('dialog', { name: 'Import a dashboard' });
    await imp.getByRole('listitem').first().waitFor(); // templates listed
    await imp.getByRole('tab', { name: 'File' }).click();
    await imp.locator('input[type=file]').setInputFiles({ name: 'kpis.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(KPIS)) });
    await imp.getByRole('heading', { name: 'Tessera dashboard: KPIs' }).waitFor();
    expect(await imp.getByLabel('Datasource for db (exists here)').inputValue()).toBe('db');
    await imp.getByRole('button', { name: 'Create dashboard' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/d/kpis');

    // The dashboard page: the element shows the panel; time range and variable go into the URL.
    await page.locator('tessera-panel').getByText('42').waitFor();
    await page.locator('tessera-dashboard').getByLabel('Time').selectOption('now-7d');
    await page.locator('tessera-dashboard').getByLabel('Region').selectOption('south');
    await expect.poll(() => new URL(page.url()).searchParams.get('vars')).toBe('{"region":"south"}');
    expect(new URL(page.url()).searchParams.get('from')).toBe('now-7d');
    await page.reload();
    await page.locator('tessera-panel').getByText('42').waitFor();
    expect(await page.locator('tessera-dashboard').getByLabel('Region').inputValue()).toBe('south');
    expect(await page.locator('tessera-dashboard').getByLabel('Time').inputValue()).toBe('now-7d');

    // Star it, then settings: new title, folder, and only Vera may view it.
    await page.getByRole('button', { name: 'Star this dashboard' }).click();
    await page.getByRole('button', { name: 'Unstar this dashboard' }).waitFor();
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Dashboard settings' });
    await settings.getByLabel('Title').fill('KPIs 2026');
    await settings.getByLabel('Folder').selectOption({ label: 'Sales' });
    await settings.getByLabel('Everyone with the viewer role').uncheck();
    await settings.getByLabel(/Vera Viewer/).check();
    await settings.getByRole('button', { name: 'Save' }).click();
    await page.locator('tessera-dashboard').getByRole('heading', { name: 'KPIs 2026' }).waitFor();

    // Home: starred, search.
    await menu().getByRole('link', { name: 'Dashboards' }).click();
    await page.getByRole('region', { name: 'Starred' }).getByRole('link', { name: 'KPIs 2026' }).waitFor();
    await page.getByLabel('Search dashboards').fill('kpi');
    await page.getByRole('heading', { name: /1 dashboard matches/ }).waitFor();
    expect(new URL(page.url()).searchParams.get('q')).toBe('kpi');

    // Import a Grafana file: its datasource must be chosen before it can be created.
    await page.getByLabel('Search dashboards').fill('');
    await page.getByRole('button', { name: 'Import' }).click();
    await imp.getByRole('tab', { name: 'File' }).click();
    await imp.locator('input[type=file]').setInputFiles({ name: 'g.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(GRAFANA)) });
    await imp.getByRole('heading', { name: 'Grafana dashboard: From Grafana' }).waitFor();
    await imp.getByText('1 thing could not be carried over').click();
    await imp.getByText('Text panels skipped: Tessera has no text panel').waitFor();
    expect(await imp.getByRole('button', { name: 'Create dashboard' }).isDisabled()).toBe(true);
    await imp.getByLabel('Datasource for Main DB').selectOption('db');
    await imp.getByLabel('Title').fill('Converted');
    await imp.getByRole('button', { name: 'Create dashboard' }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe('/d/from-grafana');
    await page.locator('tessera-panel').getByText('7').waitFor();
    await page.locator('tessera-dashboard').getByRole('heading', { name: 'Converted' }).waitFor();

    // Vera sees KPIs (listed by name) and Revenue (viewer role), and no editing or admin controls.
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await signIn('vera@example.com', 'vera password 1');
    await page.getByRole('link', { name: 'KPIs 2026' }).waitFor();
    await page.getByRole('link', { name: 'Revenue' }).waitFor();
    expect(await page.getByRole('button', { name: 'New dashboard' }).count()).toBe(0);
    expect(await page.getByRole('link', { name: 'Users' }).count()).toBe(0);
    expect(await page.getByRole('link', { name: 'Datasources' }).count()).toBe(0);
    await page.getByRole('link', { name: 'KPIs 2026' }).click();
    await page.locator('tessera-panel').getByText('42').waitFor();
    expect(await page.getByRole('button', { name: 'Settings' }).count()).toBe(0);
    await page.goto(`${base}/users`);
    await page.getByText('Only admins manage users.').waitFor();

    expect(errors).toEqual([]);
    await page.close();
  });
});

import http from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { nodeHandler } from '@tesserajs/server';
import { createApp, type TesseraApp } from '@tesserajs/app';

/**
 * The standalone app in Chromium: first-run setup, sign-out, sign-in, password change and the
 * theme switch. Needs the app's UI build (pnpm build), Playwright's Chromium and a live Postgres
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

describe.skipIf(!ready)('standalone app (browser)', () => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  let app: TesseraApp;
  let server: http.Server;
  let browser: Browser;
  let base = '';

  beforeAll(async () => {
    app = await createApp({ pool, schema, setupCode: 'ABCD-EFGH', log: () => {} });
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
    await page.getByRole('heading', { name: 'Welcome, Ada Admin' }).waitFor();

    // A reload keeps the session (the cookie), and the theme switch flips and remembers.
    await page.reload();
    await page.getByRole('heading', { name: 'Welcome, Ada Admin' }).waitFor();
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
    await page.getByRole('heading', { name: 'Welcome, Ada Admin' }).waitFor();

    expect(errors).toEqual([]);
    await page.close();
  });
});

import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Dashboard, Panel } from '@tesserajs/core';
import { createTessera, memoryStore, nodeHandler, type DatasourcePlugin, type WritableDashboardStore } from '@tesserajs/server';

/**
 * The built-in themes and the editor in a real browser: arranging panels, the panel editor with
 * its SQL autocomplete and ad-hoc preview, saving, conflicts and history. Uses the element's
 * browser build (pnpm build) and Playwright's Chromium; skipped when either is missing.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const assets = path.join(root, 'packages/element/dist/browser');
const chromiumPath = (() => {
  try {
    return chromium.executablePath();
  } catch {
    return '';
  }
})();
const ready = existsSync(path.join(assets, 'tessera.js')) && existsSync(chromiumPath);

const stat = (id: number, x: number, y: number, w: number, h = 3): Panel => ({
  id, type: 'stat', title: `Panel ${id}`, datasource: 'db', gridPos: { x, y, w, h }, targets: [{ refId: 'A', rawSql: `SELECT ${id}` }],
});
const initial: Dashboard = {
  uid: 'ed', title: 'Editor test', schemaVersion: 1, time: { from: 'now-24h', to: 'now' }, variables: [],
  panels: [stat(1, 0, 0, 12), stat(2, 12, 0, 12), stat(3, 0, 3, 24)],
  access: { viewers: [{ role: 'viewer' }] },
};

const adhoc: Array<{ targets: Array<Record<string, unknown>> }> = [];

/** Answers SELECT <n> with n, anything else with 0. */
const plugin: DatasourcePlugin<unknown, { rawSql?: string }> = {
  type: 'fakesql',
  configSchema: {},
  querySchema: { type: 'object', required: ['rawSql'], properties: { rawSql: { type: 'string', format: 'sql' } } },
  secretFields: [],
  create: () => ({
    query: async (q) => [{ fields: [{ name: 'n', type: 'number', values: [Number(/SELECT (\d+)/.exec(q.rawSql ?? '')?.[1] ?? 0)] }] }],
    testConnection: async () => ({ ok: true, message: 'ok' }),
    dispose: async () => {},
    schema: async () => ({ tables: [{ name: 'orders', columns: [{ name: 'id', type: 'integer' }, { name: 'created_at', type: 'timestamp' }] }] }),
  }),
};

/** A fresh in-memory store per test, behind one object the handler keeps. */
let inner: WritableDashboardStore;
const store: WritableDashboardStore = {
  list: () => inner.list(),
  get: (uid) => inner.get(uid),
  save: (d, o) => inner.save(d, o),
  delete: (uid) => inner.delete(uid),
  versions: (uid) => inner.versions(uid),
  getVersion: (uid, n) => inner.getVersion(uid, n),
};
let server: http.Server;
let browser: Browser;
let base = '';

const page = (theme = '', extraHead = '') => `<!doctype html><html${theme}><meta charset="utf-8"><title>t</title>
<style>body { margin: 0; font-family: sans-serif }</style>${extraHead}
<script type="module" src="/assets/tessera.js"></script>
<tessera-dashboard api="/tessera" uid="ed"></tessera-dashboard>`;

describe.skipIf(!ready)('themes and editor in a browser', () => {
  beforeAll(async () => {
    const tessera = createTessera({
      basePath: '/tessera',
      store,
      datasources: { db: { plugin, config: {} } },
      currentUser: (req) => {
        const role = /role=(\w+)/.exec(req.headers.get('cookie') ?? '')?.[1] ?? 'admin';
        return { id: role, roles: role === 'admin' ? ['superadmin'] : ['viewer'] };
      },
      cache: { ttlMs: 0 },
      limits: { queriesPerMinute: 10_000 },
    });
    const api = nodeHandler(tessera);
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/tessera/query/adhoc') {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString());
        adhoc.push(body);
        (req as unknown as { body: unknown }).body = body;
        return api(req, res);
      }
      if (url.pathname.startsWith('/tessera/')) return api(req, res);
      if (url.pathname.startsWith('/assets/')) {
        const file = path.join(assets, path.basename(url.pathname));
        if (!existsSync(file)) return void res.writeHead(404).end();
        return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(file));
      }
      const theme = url.searchParams.get('html') ?? '';
      const head = url.searchParams.get('head') ?? '';
      res.writeHead(200, { 'content-type': 'text/html' }).end(page(theme, head));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise((r) => server?.close(r));
  });

  beforeEach(() => {
    adhoc.length = 0;
    inner = memoryStore([initial], { writable: true });
  });

  async function open(query = '', opts: { role?: string; scheme?: 'light' | 'dark' } = {}): Promise<Page> {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, colorScheme: opts.scheme ?? 'light' });
    if (opts.role) await ctx.addCookies([{ name: 'role', value: opts.role, url: base }]);
    const p = await ctx.newPage();
    await p.goto(`${base}/${query}`);
    await p.locator('tessera-panel').first().waitFor();
    await p.waitForTimeout(300);
    return p;
  }

  const panelStyle = (p: Page, prop: 'backgroundColor' | 'boxShadow') =>
    p.locator('tessera-panel').first().evaluate((el, k) => getComputedStyle(el)[k], prop);
  const mode = (p: Page) => p.locator('tessera-dashboard').getAttribute('data-mode');

  it('uses the neomorphic light theme by default, and dark from the page or the OS', async () => {
    const light = await open();
    expect(await mode(light)).toBe('light');
    expect(await panelStyle(light, 'backgroundColor')).toBe('rgb(233, 237, 244)');
    expect(await panelStyle(light, 'boxShadow')).toContain('rgb(200, 206, 219)');

    // The host flips <html data-theme>: the dashboard follows without a reload.
    await light.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
    await expect.poll(() => mode(light)).toBe('dark');
    expect(await panelStyle(light, 'backgroundColor')).toBe('rgb(38, 43, 54)');
    await light.close();

    const os = await open('', { scheme: 'dark' });
    expect(await mode(os)).toBe('dark');
    await os.close();
  });

  it('lets host variables and the theme attribute win', async () => {
    const p = await open(`?head=${encodeURIComponent('<style>:root { --tessera-panel-bg: #ffffff; --tessera-panel-shadow: none }</style>')}`);
    expect(await panelStyle(p, 'backgroundColor')).toBe('rgb(255, 255, 255)');
    expect(await panelStyle(p, 'boxShadow')).toBe('none');
    await p.locator('tessera-dashboard').evaluate((el) => el.setAttribute('theme', 'dark'));
    await expect.poll(() => mode(p)).toBe('dark');
    expect(await panelStyle(p, 'backgroundColor')).toBe('rgb(255, 255, 255)'); // still the host's
    await p.close();
  });

  it('shows Edit only to editors with a writable store', async () => {
    const viewer = await open('', { role: 'viewer' });
    expect(await viewer.locator('tessera-dashboard button', { hasText: 'Edit' }).count()).toBe(0);
    await viewer.close();
    const admin = await open();
    expect(await admin.locator('tessera-dashboard button', { hasText: 'Edit' }).count()).toBe(1);
    await admin.close();
  });

  const editor = (p: Page) => p.locator('tessera-dashboard-editor');
  /** Text a panel draws in its shadow root (innerText does not reach into it). */
  const shown = (loc: ReturnType<Page['locator']>) =>
    loc.evaluate((el) => (el.matches('tessera-panel') ? el : el.querySelector('tessera-panel'))!.shadowRoot!.textContent ?? '');
  const cell = (p: Page, id: number) => editor(p).locator(`.cell[data-id="${id}"]`);

  async function startEditing(p: Page) {
    await p.locator('tessera-dashboard button', { hasText: 'Edit' }).click();
    await cell(p, 1).waitFor();
    await p.waitForTimeout(200);
  }

  it('moves a panel by dragging, saves a new version, and shows it after leaving edit mode', async () => {
    const p = await open();
    await startEditing(p);
    // Drag panel 3 (full width, row 2) to the top: panels 1 and 2 are pushed down.
    const handle = cell(p, 3).locator('.move');
    const from = (await handle.boundingBox())!;
    const target = (await cell(p, 1).boundingBox())!;
    await p.mouse.move(from.x + 40, from.y + 10);
    await p.mouse.down();
    await p.mouse.move(from.x + 40, target.y + 5, { steps: 8 });
    await p.mouse.up();
    expect(await editor(p).locator('.status').innerText()).toBe('Unsaved changes');

    await editor(p).locator('input.msg').fill('Totals first');
    await editor(p).locator('button.primary', { hasText: 'Save' }).click();
    await editor(p).waitFor({ state: 'detached' });
    const saved = (await store.get('ed'))!;
    expect(saved.version).toBe(2);
    expect(Object.fromEntries(saved.panels.map((x) => [x.id, [x.gridPos.x, x.gridPos.y]]))).toEqual({ 1: [0, 3], 2: [12, 3], 3: [0, 0] });
    expect((await store.versions('ed'))[0]!.message).toBe('Totals first');
    // Back in view mode, in the new order.
    const tops = await p.locator('tessera-dashboard tessera-panel').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(tops[0]).toBeLessThan(tops[1]!);
    await p.close();
  });

  it('resizes and moves with the keyboard', async () => {
    const p = await open();
    await startEditing(p);
    await cell(p, 1).locator('.move').focus();
    await p.keyboard.press('Shift+ArrowDown');
    await p.keyboard.press('Shift+ArrowDown');
    await p.keyboard.press('ArrowRight');
    const h = await cell(p, 1).evaluate((el) => getComputedStyle(el).getPropertyValue('--h').trim());
    expect(h).toBe('5');
    expect(await cell(p, 1).evaluate((el) => getComputedStyle(el).getPropertyValue('--x').trim())).toBe('2');
    await p.close();
  });

  it('edits a panel with SQL autocomplete and an ad-hoc preview, then applies it', async () => {
    const p = await open();
    await startEditing(p);
    await cell(p, 2).hover();
    await cell(p, 2).locator('button', { hasText: 'Edit' }).click();
    const ta = p.locator('tessera-panel-editor tessera-sql-input textarea');
    await ta.waitFor();
    await ta.fill('');
    await ta.pressSequentially('SELECT 42 FROM ord');
    const list = p.locator('tessera-sql-input li');
    await expect.poll(() => list.allInnerTexts()).toEqual([expect.stringContaining('orders')]);
    await p.keyboard.press('Enter');
    expect(await ta.inputValue()).toBe('SELECT 42 FROM orders');
    await ta.pressSequentially(' WHERE $__ti');
    await p.keyboard.press('Enter'); // $__timeFilter(), caret inside the parentheses
    await ta.pressSequentially('created');
    await p.keyboard.press('Tab');
    expect(await ta.inputValue()).toBe('SELECT 42 FROM orders WHERE $__timeFilter(created_at)');

    await p.keyboard.press('Control+Enter');
    await expect.poll(() => adhoc.length).toBe(1);
    expect(adhoc[0]!.targets).toEqual([{ refId: 'A', rawSql: 'SELECT 42 FROM orders WHERE $__timeFilter(created_at)' }]);
    const preview = p.locator('tessera-panel-editor tessera-panel');
    await expect.poll(() => shown(preview)).toContain('42');

    // Display changes redraw without running the query again.
    await p.locator('tessera-panel-editor button', { hasText: 'Display' }).click();
    await p.locator('tessera-panel-editor label', { hasText: 'Title' }).locator('input').fill('Answer');
    await p.locator('tessera-panel-editor label', { hasText: 'Unit' }).locator('input').fill('pts');
    await expect.poll(() => shown(preview)).toContain('pts');
    expect(adhoc).toHaveLength(1);

    await p.locator('tessera-panel-editor button.primary', { hasText: 'Apply' }).click();
    await p.locator('tessera-panel-editor').waitFor({ state: 'detached' });
    // The grid panel now previews its unsaved query through /query/adhoc too.
    await expect.poll(() => shown(cell(p, 2))).toContain('42');
    expect(await shown(cell(p, 2))).toContain('Answer');
    await p.close();
  });

  it('adds a panel and removes one', async () => {
    const p = await open();
    await startEditing(p);
    await editor(p).locator('button', { hasText: 'Add panel' }).click();
    const ta = p.locator('tessera-panel-editor tessera-sql-input textarea');
    await ta.waitFor();
    await ta.fill('SELECT 7');
    await p.locator('tessera-panel-editor button.primary', { hasText: 'Apply' }).click();
    await expect.poll(() => cell(p, 4).count()).toBe(1);

    p.once('dialog', (d) => void d.accept());
    await cell(p, 1).hover();
    await cell(p, 1).locator('button', { hasText: 'Remove' }).click();
    await expect.poll(() => cell(p, 1).count()).toBe(0);
    await editor(p).locator('button.primary', { hasText: 'Save' }).click();
    await editor(p).waitFor({ state: 'detached' });
    const saved = (await store.get('ed'))!;
    expect(saved.panels.map((x) => x.id).sort()).toEqual([2, 3, 4]);
    expect(saved.panels.find((x) => x.id === 4)).toMatchObject({ datasource: 'db', targets: [{ refId: 'A', rawSql: 'SELECT 7' }] });
    // Panel 2 floated into the gap panel 1 left.
    expect(saved.panels.find((x) => x.id === 2)!.gridPos).toMatchObject({ x: 12, y: 0 });
    await p.close();
  });

  it('refuses to overwrite a newer save silently, then saves over it when asked', async () => {
    const p = await open();
    await startEditing(p);
    await editor(p).locator('input.title').fill('Mine');
    await store.save({ ...initial, title: 'Theirs' }, { expectedVersion: 1 }); // someone else saves
    await editor(p).locator('button.primary', { hasText: 'Save' }).click();
    const notice = editor(p).locator('.notice.error');
    await expect.poll(() => notice.innerText()).toContain('saved version 2');
    expect((await store.get('ed'))!.title).toBe('Theirs');
    await notice.locator('button', { hasText: 'Save mine over it' }).click();
    await editor(p).waitFor({ state: 'detached' });
    expect(await store.get('ed')).toMatchObject({ title: 'Mine', version: 3 });
    await p.close();
  });

  it('restores an old version into the editor, which saves it as a new version', async () => {
    await store.save({ ...initial, title: 'Second' }, { expectedVersion: 1 });
    const p = await open();
    await startEditing(p);
    await editor(p).locator('button', { hasText: 'History' }).click();
    const v1 = editor(p).locator('aside li', { hasText: 'Version 1' });
    await v1.locator('button', { hasText: 'Restore' }).click();
    await expect.poll(() => editor(p).locator('input.title').inputValue()).toBe('Editor test');
    expect(await editor(p).locator('input.msg').inputValue()).toBe('Restore version 1');
    await editor(p).locator('button.primary', { hasText: 'Save' }).click();
    await editor(p).waitFor({ state: 'detached' });
    expect(await store.get('ed')).toMatchObject({ title: 'Editor test', version: 3 });
    await p.close();
  });
});

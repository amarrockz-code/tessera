import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright-core';
import type { Dashboard, Panel } from '@tesserajs/core';
import { createTessera, memoryStore, nodeHandler, type DatasourcePlugin } from '@tesserajs/server';

/**
 * <tessera-dashboard> in a real browser: the multi-value dropdown and the narrow-width reflow.
 * Uses the element's browser build (pnpm build) and Playwright's Chromium
 * (npx playwright-core install chromium). Skipped when either is missing.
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

const FAMILIES = ['Anderson', 'Brown', 'Chen', 'Diaz', 'Evans', 'Fischer', 'Garcia', 'Haddad', 'Iyer', 'Jones'];

const stat = (id: number, x: number, y: number, w: number): Panel =>
  ({ id, type: 'stat', title: `Panel ${id}`, datasource: 'fake', gridPos: { x, y, w, h: 3 }, targets: [{ refId: 'A' }] }) as Panel;

const dashboard: Dashboard = {
  uid: 'ui',
  title: 'UI test',
  schemaVersion: 1,
  time: { from: 'now-24h', to: 'now' },
  variables: [{ name: 'family', label: 'Family', type: 'custom', options: FAMILIES, multi: true }],
  // Listed out of order on purpose: the grid shows them by row, then column.
  panels: [stat(5, 12, 6, 12), stat(4, 0, 6, 12), stat(3, 0, 3, 24), stat(2, 6, 0, 6), stat(1, 0, 0, 6)],
};

/** Every /query the browser sends: panel id and the family variable. */
const queries: Array<{ panelId: number; family: unknown }> = [];

const fake: DatasourcePlugin<unknown, unknown> = {
  type: 'fake',
  configSchema: {},
  querySchema: {},
  secretFields: [],
  create: () => ({
    query: async (_q, ctx) => {
      const v = ctx.vars.family;
      return [{ fields: [{ name: 'n', type: 'number', values: [v?.kind === 'values' ? v.values.length : -1] }] }];
    },
    testConnection: async () => ({ ok: true, message: 'ok' }),
    dispose: async () => {},
  }),
};

const PAGE = `<!doctype html><meta charset="utf-8"><title>t</title>
<style>body { margin: 0; font-family: sans-serif } tessera-dashboard { display: block; padding: 16px }</style>
<script type="module" src="/assets/tessera.js"></script>
<tessera-dashboard api="/tessera" uid="ui"></tessera-dashboard>`;

let server: http.Server;
let browser: Browser;
let base = '';

describe.skipIf(!ready)('<tessera-dashboard> in a browser', () => {
  beforeAll(async () => {
    const tessera = createTessera({
      basePath: '/tessera',
      store: memoryStore([dashboard]),
      datasources: { fake: { plugin: fake, config: {} } },
      currentUser: () => ({ id: 'u', roles: ['superadmin'] }),
      cache: { ttlMs: 0 },
      limits: { queriesPerMinute: 10_000 },
    });
    const api = nodeHandler(tessera);
    server = http.createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/tessera/query') {
        // Record what the browser asked for, then let the handler answer.
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { panelId: number; vars?: { family?: unknown } };
        queries.push({ panelId: body.panelId, family: body.vars?.family });
        (req as unknown as { body: unknown }).body = body;
        return api(req, res);
      }
      if (url.pathname.startsWith('/tessera/')) return api(req, res);
      if (url.pathname.startsWith('/assets/')) {
        const file = path.join(assets, path.basename(url.pathname));
        if (!existsSync(file)) return void res.writeHead(404).end();
        return void res.writeHead(200, { 'content-type': 'text/javascript' }).end(await readFile(file));
      }
      res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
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
    queries.length = 0;
  });

  async function open(width: number): Promise<Page> {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.goto(base);
    await page.locator('tessera-panel').first().waitFor();
    // Wait for the first round of panel queries to finish.
    await expect.poll(() => queries.length).toBeGreaterThanOrEqual(5);
    await page.waitForTimeout(200);
    return page;
  }

  const trigger = (page: Page) => page.locator('tessera-dashboard .trigger');
  const option = (page: Page, name: string) => page.locator('tessera-dashboard .menu label.opt:not(.all)', { hasText: name });

  it('shows a dropdown button, not a list box, and applies changes once when it closes', async () => {
    const page = await open(1200);
    expect(await page.locator('tessera-dashboard select[multiple]').count()).toBe(0);
    expect(await trigger(page).innerText()).toContain('All');
    expect(await page.locator('tessera-dashboard .menu').count()).toBe(0);

    // Hosts keep variable values in the URL through this event.
    await page.evaluate(() => {
      const w = window as unknown as { varsEvents: unknown[] };
      w.varsEvents = [];
      document.querySelector('tessera-dashboard')!.addEventListener('tessera:vars-change', (e) => w.varsEvents.push((e as CustomEvent).detail.vars));
    });
    await trigger(page).click();
    expect(await trigger(page).getAttribute('aria-expanded')).toBe('true');
    expect(await option(page, '').count()).toBe(FAMILIES.length);
    queries.length = 0;

    await option(page, 'Chen').click();
    await option(page, 'Anderson').click();
    await page.waitForTimeout(300);
    expect(queries).toHaveLength(0); // nothing runs while the menu is open
    expect(await trigger(page).innerText()).toContain('8 selected');

    await page.mouse.click(5, 880); // outside
    await expect.poll(() => queries.length).toBe(5);
    await page.waitForTimeout(300);
    expect(queries).toHaveLength(5); // one round, not one per click
    // Options keep their own order, whatever order they were clicked in.
    expect(queries[0]!.family).toEqual(FAMILIES.filter((f) => f !== 'Chen' && f !== 'Anderson'));
    expect(await page.locator('tessera-dashboard .menu').count()).toBe(0);
    const events = await page.evaluate(() => (window as unknown as { varsEvents: Array<{ family: string[] }> }).varsEvents);
    expect(events).toHaveLength(1);
    expect(events[0]!.family).toEqual(queries[0]!.family);
    await page.close();
  });

  it('search filters the options; Select all and Escape apply; reopening without changes runs nothing', async () => {
    const page = await open(1200);
    await trigger(page).click();
    await page.locator('tessera-dashboard .menu input[type=search]').fill('an');
    // Anderson, Haddad, ... : case-insensitive substring match; Select all is hidden while searching.
    const shown = await option(page, '').allInnerTexts();
    expect(shown.map((s) => s.trim())).toEqual(FAMILIES.filter((f) => f.toLowerCase().includes('an')));
    expect(await page.locator('tessera-dashboard .menu label.all').count()).toBe(0);
    await page.locator('tessera-dashboard .menu input[type=search]').fill('zzz');
    expect(await page.locator('tessera-dashboard .menu .empty').innerText()).toBe('No matches');
    await page.locator('tessera-dashboard .menu input[type=search]').fill('');

    queries.length = 0;
    await page.locator('tessera-dashboard .menu label.all').click(); // all were selected: clears
    expect(await trigger(page).innerText()).toContain('None');
    await option(page, 'Iyer').click();
    await page.keyboard.press('Escape');
    await expect.poll(() => queries.length).toBe(5);
    expect(queries[0]!.family).toEqual(['Iyer']);
    expect(await trigger(page).innerText()).toContain('Iyer');

    await trigger(page).click();
    await trigger(page).click();
    await page.waitForTimeout(400);
    expect(queries).toHaveLength(5);
    await page.close();
  });

  async function boxes(page: Page) {
    return page.locator('tessera-dashboard tessera-panel').evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { title: e.shadowRoot?.textContent?.match(/Panel \d/)?.[0], x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) };
      }));
  }

  it('keeps the designed columns on a wide screen', async () => {
    const page = await open(1200);
    const b = await boxes(page);
    expect(b.map((p) => p.title)).toEqual(['Panel 1', 'Panel 2', 'Panel 3', 'Panel 4', 'Panel 5']);
    const [p1, p2, p3, p4, p5] = b;
    expect(p1!.y).toBe(p2!.y); // stats side by side
    expect(p2!.x).toBeGreaterThan(p1!.x);
    expect(p3!.w).toBeGreaterThan(p1!.w * 3); // full width
    expect(p4!.y).toBe(p5!.y);
    expect(Math.abs(p4!.w - p5!.w)).toBeLessThanOrEqual(1);
    await page.close();
  });

  it('reflows below 768px: small panels two per row, the rest full width, in reading order', async () => {
    const page = await open(520);
    const b = await boxes(page);
    const [p1, p2, p3, p4, p5] = b;
    const full = p3!.w;
    expect(p1!.y).toBe(p2!.y);
    expect(Math.abs(p1!.w * 2 - full)).toBeLessThanOrEqual(20); // half, minus the gap
    for (const p of [p4!, p5!]) expect(p.w).toBe(full);
    // Panel 4 (x 0) comes before panel 5 (x 12), each on its own row.
    expect(p4!.y).toBeLessThan(p5!.y);
    expect(p3!.y).toBeLessThan(p4!.y);
    // No horizontal scrolling.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.close();
  });

  it('fits a phone with a wide host gap (23 gaps of 20px are wider than the screen)', async () => {
    for (const width of [320, 390]) {
      const page = await open(width);
      await page.addStyleTag({ content: ':root { --tessera-gap: 20px }' });
      await page.waitForTimeout(200);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const [p1, p2, p3] = await boxes(page);
      expect(p1!.y).toBe(p2!.y);
      expect(p2!.x - (p1!.x + p1!.w)).toBeCloseTo(20, 0); // the host's gap is kept
      expect(p3!.x + p3!.w).toBeLessThanOrEqual(width);
      await page.close();
    }
  });

  it('reflows by its own width, not the window: a narrow container in a wide window', async () => {
    const page = await open(1200);
    await page.addStyleTag({ content: 'tessera-dashboard { width: 480px }' });
    await page.waitForTimeout(200);
    const b = await boxes(page);
    expect(b[3]!.w).toBe(b[2]!.w);
    expect(b[3]!.y).toBeLessThan(b[4]!.y);
    await page.close();
  });
});

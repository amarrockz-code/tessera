import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { nextRoute, nodeHandler, type NodeHandlerOptions } from './adapters.js';

/** Echoes what the handler received. */
const echo = {
  async handle(req: Request) {
    return Response.json({ url: req.url, method: req.method, body: await req.text(), cookie: req.headers.get('cookie') });
  },
};

let server: http.Server | undefined;
afterEach(() => server?.close());

async function serve(options?: NodeHandlerOptions, parsedBody?: unknown) {
  const h = nodeHandler(echo, options);
  server = http.createServer((req, res) => {
    if (parsedBody !== undefined) Object.assign(req, { body: parsedBody });
    void h(req, res);
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('nodeHandler', () => {
  it('passes method, URL, headers and body through', async () => {
    const base = await serve();
    const res = await fetch(base + '/tessera/query?x=1', { method: 'POST', body: '{"a":1}', headers: { cookie: 's=1' } });
    expect(await res.json()).toEqual({ url: base + '/tessera/query?x=1', method: 'POST', body: '{"a":1}', cookie: 's=1' });
  });

  it('uses publicOrigin for the request URL', async () => {
    const base = await serve({ publicOrigin: 'https://admin.example.com' });
    const res = await fetch(base + '/tessera/dashboards');
    expect(((await res.json()) as { url: string }).url).toBe('https://admin.example.com/tessera/dashboards');
  });

  it('413 for bodies over the limit', async () => {
    const base = await serve({ maxBodyBytes: 10 });
    const res = await fetch(base + '/tessera/query', { method: 'POST', body: 'x'.repeat(11) });
    expect(res.status).toBe(413);
  });

  it('reuses a body an Express body parser already read', async () => {
    const base = await serve({}, { panelId: 1 });
    const res = await fetch(base + '/tessera/query', { method: 'POST', body: 'ignored' });
    expect(((await res.json()) as { body: string }).body).toBe('{"panelId":1}');
  });
});

describe('nextRoute', () => {
  it('routes every method to the handler', async () => {
    const r = nextRoute(echo);
    const res = await r.DELETE(new Request('http://x.test/api/tessera/dashboards/a', { method: 'DELETE' }));
    expect(((await res.json()) as { method: string }).method).toBe('DELETE');
  });
});

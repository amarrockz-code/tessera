import type { IncomingMessage, ServerResponse } from 'node:http';

interface Handler {
  handle(req: Request): Promise<Response>;
}

/**
 * Next.js App Router. In app/api/tessera/[...path]/route.ts:
 *
 *   export const runtime = 'nodejs';
 *   export const { GET, POST, PUT, DELETE } = nextRoute(tessera);
 */
export function nextRoute(tessera: Handler) {
  const route = (req: Request) => tessera.handle(req);
  return { GET: route, POST: route, PUT: route, PATCH: route, DELETE: route };
}

export interface NodeHandlerOptions {
  /**
   * The origin browsers use for this server, e.g. 'https://admin.example.com'. Needed behind a
   * TLS proxy: otherwise the origin is taken as http://<Host header> and same-site POSTs look cross-origin.
   */
  publicOrigin?: string;
  /** Larger request bodies get 413. Default 1 MB. */
  maxBodyBytes?: number;
}

/**
 * node:http, Express and NestJS (Express platform). Call it only for paths under the handler's basePath:
 *
 *   if (url.pathname.startsWith('/tessera/')) return tesseraNode(req, res);
 */
export function nodeHandler(tessera: Handler, options: NodeHandlerOptions = {}) {
  const maxBody = options.maxBodyBytes ?? 1_000_000;

  return async (req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> => {
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });

    let body: Buffer | undefined;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      if (req.body !== undefined) {
        // A body parser (express.json()) already read the stream.
        body = Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
      } else {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > maxBody) {
            res.writeHead(413, { 'content-type': 'application/json' }).end('{"error":"Request body too large"}');
            req.destroy();
            return;
          }
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
      }
      if (body.length > maxBody) {
        res.writeHead(413, { 'content-type': 'application/json' }).end('{"error":"Request body too large"}');
        return;
      }
    }

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }
    const origin = options.publicOrigin ?? `http://${req.headers.host ?? 'localhost'}`;
    const out = await tessera.handle(
      // A plain Uint8Array is a valid body under both Node's and the DOM's fetch types.
      new Request(new URL(req.url ?? '/', origin), { method: req.method, headers, body: body && new Uint8Array(body), signal: ac.signal }),
    );
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(Buffer.from(await out.arrayBuffer()));
  };
}

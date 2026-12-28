import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { CommandError, parseArgs } from '../shared/commands.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { GUIDE } from '../shared/guide.ts';
import { Clients } from './clients.ts';
import { handleMcp, jsonSchema } from './mcp.ts';
import { Store } from './store.ts';
import { createTools } from './tools.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT ?? 4400);
const production = process.env.NODE_ENV === 'production';
const url = `http://localhost:${port}`;

const store = new Store(process.env.DATA_DIR ?? path.join(root, 'data'));
await store.init();
const clients = new Clients(url);
const tools = createTools(store, clients);
const snapshot = () => ({ project: store.project, history: store.history });
store.onChange(() => clients.broadcast('project', snapshot()));

const app = new Hono();
app.onError((e, c) => {
  if (e instanceof CommandError) return c.json({ error: { code: e.code, message: e.message, hint: e.hint } }, 400);
  console.error(e);
  return c.json({ error: { code: 'internal', message: 'Interner Fehler' } }, 500);
});

app.get('/llms.txt', (c) => c.text(`${GUIDE}\n## Schnittstellen\n- MCP (Streamable HTTP): ${url}/mcp\n- REST: POST ${url}/api/tools/<name> mit JSON-Argumenten\n- Schema: ${url}/api/openapi.json\n`));
app.get('/api/state', (c) => c.json(snapshot()));
app.get('/api/floorplan.svg', (c) => c.body(floorplanSvg(store.project), 200, { 'Content-Type': 'image/svg+xml' }));
app.get('/api/tools', (c) => c.json(tools.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: jsonSchema(t) }))));
app.get('/api/openapi.json', (c) =>
  c.json({
    openapi: '3.1.0',
    info: { title: 'Raumplaner', version: '0.1.0', description: GUIDE },
    servers: [{ url }],
    paths: Object.fromEntries(
      tools.map((t) => [
        `/api/tools/${t.name}`,
        {
          post: {
            operationId: t.name,
            summary: t.title,
            description: t.description,
            requestBody: { content: { 'application/json': { schema: jsonSchema(t) } } },
            responses: { 200: { description: 'Ergebnis. Bildwerkzeuge liefern mit "Accept: image/png" direkt das Bild.' }, 400: { description: 'Fehler mit code, message und hint.' } },
          },
        },
      ]),
    ),
  }),
);

app.post('/api/tools/:name', async (c) => {
  const tool = tools.find((t) => t.name === c.req.param('name'));
  if (!tool) throw new CommandError('unknown_tool', `Werkzeug "${c.req.param('name')}" gibt es nicht.`, `Verfügbar: ${tools.map((t) => t.name).join(', ')}`);
  const text = await c.req.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new CommandError('invalid_json', 'Der Anfragetext ist kein gültiges JSON.');
  }
  const { data, image } = await tool.run(parseArgs(tool.input, body, tool.name));
  if (image && c.req.header('accept')?.includes('image/')) return c.body(new Uint8Array(image), 200, { 'Content-Type': 'image/png' });
  return c.json(image ? { ...data, image: { mimeType: 'image/png', data: image.toString('base64') } } : data);
});

// ---------- Verbindung zu den Browserfenstern ----------
app.get('/api/events', (c) =>
  streamSSE(c, async (stream) => {
    const id = clients.add((event, data) => void stream.writeSSE({ event, data: JSON.stringify(data) }));
    stream.onAbort(() => clients.remove(id));
    await stream.writeSSE({ event: 'hello', data: JSON.stringify({ client: id, ...snapshot() }) });
    while (!stream.aborted) {
      await stream.sleep(15_000);
      await stream.writeSSE({ event: 'ping', data: '' });
    }
  }),
);
app.post('/api/clients/:id', async (c) => {
  const s = (await c.req.json()) as { canRender?: boolean; visible?: boolean };
  clients.update(c.req.param('id'), { canRender: !!s.canRender, visible: !!s.visible });
  return c.json({ ok: true });
});
app.post('/api/renders/:id', async (c) => {
  const isImage = c.req.header('content-type')?.startsWith('image/png');
  const result = isImage ? Buffer.from(await c.req.arrayBuffer()) : new CommandError('render_failed', String(((await c.req.json()) as { message?: string }).message).slice(0, 500));
  return c.json({ ok: clients.finish(c.req.param('id'), result) });
});

const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Nur Zugriffe vom eigenen Rechner. Schützt vor fremden Webseiten und DNS-Rebinding. */
function allowed(req: http.IncomingMessage): boolean {
  const host = (h: string) => { try { return LOCAL.has(new URL(h).hostname); } catch { return false; } };
  return host(`http://${req.headers.host}`) && (!req.headers.origin || host(req.headers.origin));
}

const server = http.createServer();
let front: (req: http.IncomingMessage, res: http.ServerResponse) => void;
if (production) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), path.join(root, 'dist')) || 'dist' }));
  front = getRequestListener(app.fetch);
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ root, server: { middlewareMode: true, ws: { server } }, appType: 'spa' });
  front = (req, res) => vite.middlewares(req, res);
}
const api = getRequestListener(app.fetch);

server.on('request', (req, res) => {
  if (!allowed(req)) {
    res.writeHead(403).end('Nur lokal erreichbar');
    return;
  }
  const p = (req.url ?? '/').split('?')[0];
  if (p === '/mcp') handleMcp(tools, req, res).catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500).end(); });
  else if (p.startsWith('/api/') || p === '/llms.txt') void api(req, res);
  else front(req, res);
});
server.listen(port, '127.0.0.1', () => console.log(`Raumplaner läuft auf ${url}\nMCP-Endpunkt: ${url}/mcp`));

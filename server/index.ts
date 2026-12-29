import fs from 'node:fs/promises';
import http from 'node:http';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { getRequestListener } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import type { ViteDevServer } from 'vite';
import { streamSSE } from 'hono/streaming';
import { CommandError, parseArgs } from '../shared/commands.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { GUIDE } from '../shared/guide.ts';
import { Assets } from './assets.ts';
import { Clients } from './clients.ts';
import { handleMcp, jsonSchema } from './mcp.ts';
import { Photos, SCAN_LIMIT } from './photos.ts';
import { Store } from './store.ts';
import { createTools, updateModels } from './tools.ts';

const root = path.resolve(import.meta.dir, '..');
const port = Number(process.env.PORT ?? 4400);
const production = process.env.NODE_ENV === 'production';
const url = `http://localhost:${port}`;

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
/**
 * Überdauert den Austausch des Codes: Mit "bun --hot" läuft diese Datei nach jeder Änderung erneut,
 * der Prozess bleibt aber bestehen. Projektstand, Verlauf, Browserfenster und Port gehen so nicht verloren.
 */
const kept = ((globalThis as { raumplaner?: object }).raumplaner ??= {}) as { store?: Store; clients?: Clients; server?: http.Server; vite?: ViteDevServer; handle?: Handler; watcher?: FSWatcher };

const dataDir = process.env.DATA_DIR ?? path.join(root, 'data');
const assets = new Assets(dataDir);
await assets.init();
const photos = new Photos(dataDir), store = new Store(dataDir, kept.store, assets, photos);
if (!kept.store) { await photos.init(); await store.init(); }
else await store.refreshAssets();
const clients = new Clients(url, kept.clients);
const tools = createTools(store, clients, assets, photos);
const snapshot = () => ({ project: store.project, history: store.history });
store.onChange(() => clients.broadcast('project', snapshot()));
assets.onChange = () => clients.broadcast('assets', {});

// Neue und geänderte Modelldateien sofort übernehmen, auch wenn gerade kein Werkzeug aufgerufen wird.
kept.watcher?.close();
let waiting: ReturnType<typeof setTimeout> | undefined;
try {
  kept.watcher = watch(assets.models.dir, { recursive: true }, () => {
    clearTimeout(waiting);
    waiting = setTimeout(() => void updateModels(assets, store).catch((e) => console.error(e)), 150);
  });
} catch (e) { console.error('Der Ordner für Möbelmodelle lässt sich nicht beobachten:', e); }

const app = new Hono();
app.onError((e, c) => {
  if (e instanceof CommandError) return c.json({ error: { code: e.code, message: e.message, hint: e.hint } }, 400);
  console.error(e);
  return c.json({ error: { code: 'internal', message: 'Interner Fehler' } }, 500);
});

app.get('/llms.txt', (c) => c.text(`${GUIDE}\n## Schnittstellen\n- MCP (Streamable HTTP): ${url}/mcp\n- REST: POST ${url}/api/tools/<name> mit JSON-Argumenten\n- Schema: ${url}/api/openapi.json\n`));
app.get('/api/state', (c) => c.json(snapshot()));
app.get('/api/floorplan.svg', (c) => c.body(floorplanSvg(store.project), 200, { 'Content-Type': 'image/svg+xml' }));
// Nummer und Prüfsumme stehen für einen festen Inhalt, der Browser darf ihn dauerhaft behalten.
app.get('/api/assets/:id/:file', async (c) => {
  const code = assets.models.bundle(/^([0-9a-f]{12})\.js$/.exec(c.req.param('file'))?.[1] ?? '');
  if (code) return c.body(code, 200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'private, max-age=31536000, immutable' });
  const version = /^(\d+)\.glb$/.exec(c.req.param('file'))?.[1], file = version ? assets.modelFile(c.req.param('id'), Number(version)) : null;
  if (!file) return c.json({ error: { code: 'asset_not_found', message: 'Dieses Modell gibt es nicht.' } }, 404);
  return c.body(new Uint8Array(await fs.readFile(file)), 200, { 'Content-Type': 'model/gltf-binary', 'Cache-Control': 'private, max-age=31536000, immutable' });
});
// Datei der iPhone-App aus dem Browser. Die Antwort geht von dort an import_scan, import_home, replace_with_scan oder create_project.
app.post('/api/scans', async (c) => {
  if (Number(c.req.header('content-length') ?? 0) > SCAN_LIMIT) throw new CommandError('invalid_scan', 'Die Datei ist zu groß für einen Raumscan.');
  return c.json({ scan: await photos.read(new Uint8Array(await c.req.arrayBuffer())) });
});
app.get('/api/photos/:file', async (c) => {
  const size = Math.min(2048, Math.max(0, Math.round(Number(c.req.query('size') ?? 0)))) || undefined;
  return c.body(new Uint8Array(await photos.image(c.req.param('file'), size)), 200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable' });
});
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
  const { data, image, imageType = 'image/png' } = await tool.run(parseArgs(tool.input, body, tool.name));
  if (image && c.req.header('accept')?.includes('image/')) return c.body(new Uint8Array(image), 200, { 'Content-Type': imageType });
  return c.json(image ? { ...data, image: { mimeType: imageType, data: image.toString('base64') } } : data);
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

const server = kept.server ?? http.createServer((req, res) => kept.handle!(req, res));
let front: Handler;
if (production) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), path.join(root, 'dist')) || 'dist' }));
  front = getRequestListener(app.fetch);
} else {
  const vite = (kept.vite ??= await (await import('vite')).createServer({ root, server: { middlewareMode: true, ws: { server } }, appType: 'spa' }));
  front = (req, res) => vite.middlewares(req, res);
}
const api = getRequestListener(app.fetch);

const handle: Handler = (req, res) => {
  if (!allowed(req)) {
    res.writeHead(403).end('Nur lokal erreichbar');
    return;
  }
  const p = (req.url ?? '/').split('?')[0];
  if (p === '/mcp') handleMcp(tools, req, res).catch((e) => { console.error(e); if (!res.headersSent) res.writeHead(500).end(); });
  else if (p.startsWith('/api/') || p === '/llms.txt') void api(req, res);
  else front(req, res);
};

// Erst hier umschalten: Scheitert der neue Code vorher, antwortet weiter der alte.
const first = !kept.server;
Object.assign(kept, { store, clients, server, handle });
if (first) server.listen(port, '127.0.0.1', () => console.log(`Raumplaner läuft auf ${url}\nMCP-Endpunkt: ${url}/mcp`));
else console.log('Server-Code ausgetauscht, ohne Neustart');

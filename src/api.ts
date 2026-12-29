import type { Project } from '../shared/model.ts';
import type { AssetInfo } from '../shared/assets.ts';
import type { CameraPose } from '../shared/camera.ts';
import type { HomeScan, Scan } from '../shared/scan.ts';
import type { Job } from './render/engine.ts';

export interface Snapshot { project: Project; history: { canUndo: boolean; canRedo: boolean } }

/** Katalogeintrag, wie ihn list_assets liefert. */
export type CatalogItem = Pick<AssetInfo, 'id' | 'name' | 'description'> & Partial<Pick<AssetInfo, 'params'>> & { size: { width: number; depth: number; height: number }; version?: number; versions?: number[] };

export class ApiError extends Error {
  hint?: string;
  constructor(message: string, hint?: string) { super(message); this.hint = hint; }
}

async function answer<T>(r: Response): Promise<T> {
  const body = await r.json();
  if (!r.ok) throw new ApiError(body.error?.message ?? 'Unbekannter Fehler', body.error?.hint);
  return body;
}

/** Ruft dasselbe Werkzeug auf, das auch Agenten benutzen. */
export async function call<T = any>(tool: string, args: object = {}): Promise<T> {
  return answer(await fetch(`/api/tools/${tool}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) }));
}

/** Liest eine Datei der iPhone-App. Fotos daraus liegen danach auf dem Server. */
export async function readScan(file: File): Promise<Scan | HomeScan> {
  return (await answer<{ scan: Scan | HomeScan }>(await fetch('/api/scans', { method: 'POST', body: file }))).scan;
}

export interface Handlers {
  project: (s: Snapshot) => void;
  /** Der Möbelkatalog hat sich geändert. */
  assets: () => void;
  view: (p: CameraPose) => void;
  render: (j: Job) => Promise<Blob>;
  online: (on: boolean) => void;
}

export function connect(h: Handlers) {
  let client = '', canRender = false;
  const es = new EventSource('/api/events');
  const announce = () => { if (client) void fetch(`/api/clients/${client}`, { method: 'POST', body: JSON.stringify({ canRender, visible: !document.hidden }) }); };
  es.addEventListener('hello', (e) => { const d = JSON.parse(e.data); client = d.client; h.online(true); h.project(d); h.assets(); announce(); });
  es.addEventListener('assets', () => h.assets());
  es.addEventListener('project', (e) => h.project(JSON.parse(e.data)));
  es.addEventListener('view', (e) => h.view(JSON.parse(e.data)));
  es.addEventListener('render', async (e) => {
    const job = JSON.parse(e.data) as Job;
    try {
      const png = await h.render(job);
      await fetch(`/api/renders/${job.id}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
    } catch (err) {
      await fetch(`/api/renders/${job.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: err instanceof Error ? err.message : String(err) }) });
    }
  });
  es.onerror = () => h.online(false);
  document.addEventListener('visibilitychange', announce);
  return { setCanRender(v: boolean) { canRender = v; announce(); }, close: () => es.close() };
}

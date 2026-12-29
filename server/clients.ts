import { randomUUID } from 'node:crypto';
import { CommandError } from '../shared/commands.ts';

export interface RenderJob {
  id: string;
  pose: unknown;
  width: number;
  height: number;
  samples: number;
  cutaway: boolean;
  /** false: nackter Raum ohne Möbel. */
  furniture: boolean;
}

interface Client {
  id: string;
  send: (event: string, data: unknown) => void;
  canRender: boolean;
  visible: boolean;
  seen: number;
}

/** Verbundene Browserfenster: Live-Aktualisierung und Render-Aufträge. */
export class Clients {
  private clients: Map<string, Client>;
  private jobs: Map<string, { resolve: (b: Buffer) => void; reject: (e: Error) => void; client: string }>;

  private url: string;

  /** previous: Vorgänger beim Austausch des Codes im laufenden Betrieb; Verbindungen und Aufträge bleiben bestehen. */
  constructor(url: string, previous?: Clients) {
    this.url = url;
    this.clients = previous?.clients ?? new Map();
    this.jobs = previous?.jobs ?? new Map();
  }

  add(send: Client['send']) {
    const id = randomUUID();
    this.clients.set(id, { id, send, canRender: false, visible: false, seen: 0 });
    return id;
  }

  remove(id: string) {
    this.clients.delete(id);
    for (const [jobId, j] of this.jobs)
      if (j.client === id) {
        this.jobs.delete(jobId);
        j.reject(new CommandError('render_aborted', 'Das Browserfenster wurde während des Renderns geschlossen.', 'App erneut öffnen und render_view wiederholen.'));
      }
  }

  update(id: string, s: { canRender: boolean; visible: boolean }) {
    const c = this.clients.get(id);
    if (c) Object.assign(c, s, { seen: Date.now() });
  }

  broadcast(event: string, data: unknown) {
    for (const c of this.clients.values()) c.send(event, data);
  }

  get count() {
    return this.clients.size;
  }

  async render(job: Omit<RenderJob, 'id'>, timeout = 90_000 + (job.width * job.height * job.samples) / 600): Promise<Buffer> {
    const find = () => [...this.clients.values()].filter((c) => c.canRender).sort((a, b) => Number(b.visible) - Number(a.visible) || b.seen - a.seen)[0];
    let pick = find();
    // Kurz warten: Das Fenster lädt vielleicht gerade noch oder verbindet sich neu.
    for (let i = 0; !pick && i < (this.clients.size ? 80 : 16); i++) {
      await new Promise((r) => setTimeout(r, 250));
      pick = find();
    }
    if (!pick) throw new CommandError('no_renderer', 'Kein Browserfenster der App ist geöffnet, deshalb kann kein Bild gerendert werden.', `${this.url} in einem Browser mit WebGPU öffnen (Chrome, Edge oder Safari 26) und erneut versuchen. get_floorplan funktioniert auch ohne Browser.`);
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.jobs.delete(id);
        reject(new CommandError('render_timeout', 'Das Rendern hat zu lange gedauert.', 'Weniger samples oder eine kleinere Auflösung wählen und das App-Fenster im Vordergrund lassen.'));
      }, timeout);
      const done = <T>(fn: (v: T) => void) => (v: T) => { clearTimeout(timer); fn(v); };
      this.jobs.set(id, { resolve: done(resolve), reject: done(reject), client: pick.id });
      pick.send('render', { ...job, id });
    });
  }

  finish(id: string, result: Buffer | Error) {
    const j = this.jobs.get(id);
    if (!j) return false;
    this.jobs.delete(id);
    if (result instanceof Error) j.reject(result);
    else j.resolve(result);
    return true;
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import type { AssetLookup } from '../shared/assets.ts';
import { refreshFurniture } from '../shared/furniture.ts';
import { emptyProject, upgradeProject, type Project } from '../shared/model.ts';
import { CommandError, execute, type CommandCall, type ExecuteResult } from '../shared/commands.ts';
import { isHome, type HomeScan, type Scan } from '../shared/scan.ts';
import type { Photos } from './photos.ts';

const HISTORY = 200;
/** Unterordner für gelöschte Projekte und Merkdatei für das zuletzt geöffnete. */
const TRASH = 'geloescht', LAST = '.zuletzt';

interface State {
  project: Project;
  undo: Project[];
  redo: Project[];
  writing: Promise<void>;
}

/** Hält das geöffnete Projekt, speichert es als JSON-Datei und führt den Verlauf. */
export class Store {
  private listeners = new Set<(p: Project) => void>();
  private state: State;
  private dir: string;
  readonly assets?: AssetLookup;
  private photos?: Photos;

  /** previous: Vorgänger beim Austausch des Codes im laufenden Betrieb, dessen Stand weitergilt. */
  constructor(dir: string, previous?: Store, assets?: AssetLookup, photos?: Photos) {
    this.dir = dir;
    this.assets = assets;
    this.photos = photos;
    if (previous) {
      const s = previous.state;
      Object.assign(s, { project: upgradeProject(s.project), undo: s.undo.map(upgradeProject), redo: s.redo.map(upgradeProject) });
    }
    this.state = previous?.state ?? { project: emptyProject('', ''), undo: [], redo: [], writing: Promise.resolve() };
  }

  get project() {
    return this.state.project;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    const projects = await this.list();
    const last = await fs.readFile(path.join(this.dir, LAST), 'utf8').catch(() => '');
    if (projects.length) await this.open((projects.find((p) => p.id === last.trim()) ?? projects[0]).id);
    else await this.create('Meine Wohnung');
  }

  onChange(fn: (p: Project) => void) {
    this.listeners.add(fn);
  }

  get history() {
    return { canUndo: this.state.undo.length > 0, canRedo: this.state.redo.length > 0 };
  }

  private file(id: string) {
    if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new CommandError('project_not_found', `Projekt "${id}" gibt es nicht.`);
    return path.join(this.dir, `${id}.json`);
  }

  private async commit(p: Project) {
    this.state.project = p;
    const file = this.file(p.id), body = JSON.stringify(p, null, 2);
    // Schreibvorgänge der Reihe nach, jeweils über eine Zwischendatei.
    this.state.writing = this.state.writing.catch(() => {}).then(async () => {
      await this.photos?.keep(p);
      await fs.writeFile(`${file}.tmp`, body);
      await fs.rename(`${file}.tmp`, file);
    });
    for (const fn of this.listeners) fn(p);
    await this.state.writing;
  }

  /** Übernimmt geänderte Modelldateien für die aufgestellten Möbel. Das ist kein eigener Schritt im Verlauf. */
  async refreshAssets() {
    const p = refreshFurniture(this.project, this.assets);
    if (p !== this.project) await this.commit({ ...p, revision: p.revision + 1 });
  }

  async run(calls: CommandCall[]): Promise<ExecuteResult> {
    const before = this.project, r = execute(before, calls, this.assets);
    this.state.undo.push(before);
    if (this.state.undo.length > HISTORY) this.state.undo.shift();
    this.state.redo = [];
    await this.commit(r.project);
    return r;
  }

  private async travel(from: Project[], to: Project[], message: string) {
    const p = from.pop();
    if (!p) throw new CommandError('nothing_to_do', message);
    to.push(this.project);
    await this.commit({ ...refreshFurniture(p, this.assets), revision: this.project.revision + 1 });
  }
  undo = () => this.travel(this.state.undo, this.state.redo, 'Es gibt nichts rückgängig zu machen.');
  redo = () => this.travel(this.state.redo, this.state.undo, 'Es gibt nichts zu wiederholen.');

  async list(): Promise<{ id: string; name: string; rooms: number; modified: string }[]> {
    const files = (await fs.readdir(this.dir)).filter((f) => f.endsWith('.json'));
    const out = await Promise.all(
      files.map(async (f) => {
        const full = path.join(this.dir, f), p = JSON.parse(await fs.readFile(full, 'utf8')) as Project;
        return { id: p.id, name: p.name, rooms: p.rooms.length, modified: (await fs.stat(full)).mtime.toISOString() };
      }),
    );
    return out.sort((a, b) => b.modified.localeCompare(a.modified));
  }

  /** Alle gespeicherten Projekte im Volltext, das geöffnete in seinem aktuellen Stand. */
  async all(): Promise<Project[]> {
    return Promise.all((await this.list()).map((p) => (p.id === this.project.id ? this.project : this.read(p.id))));
  }

  private async freeId(name: string): Promise<string> {
    const taken = new Set((await this.list()).map((p) => p.id));
    const base = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'projekt';
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    return id;
  }

  /** Neues Projekt speichern und öffnen. */
  private async start(p: Project) {
    this.state.undo = [];
    this.state.redo = [];
    await this.commit(p);
    await this.remember();
  }

  private remember = () => fs.writeFile(path.join(this.dir, LAST), this.project.id);

  private async read(id: string): Promise<Project> {
    let body: string;
    try {
      body = await fs.readFile(this.file(id), 'utf8');
    } catch {
      throw new CommandError('project_not_found', `Projekt "${id}" gibt es nicht.`, `Vorhanden: ${(await this.list()).map((p) => p.id).join(', ')}`);
    }
    return refreshFurniture(upgradeProject(JSON.parse(body)), this.assets);
  }

  /** scan: Inhalt einer Datei der iPhone-App, ein Raum oder eine Wohnung. */
  async create(name: string, scan?: object): Promise<ExecuteResult | null> {
    const p = emptyProject(await this.freeId(name), name), r = scan ? execute(p, [isHome(scan as Scan | HomeScan) ? { command: 'import_home', args: { scan } } : { command: 'import_scan', args: scan }], this.assets) : null;
    await this.start(r?.project ?? p);
    return r;
  }

  /** Kopiert ein Projekt und öffnet die Kopie. */
  async duplicate(id = this.project.id, name?: string) {
    await this.state.writing.catch(() => {});
    const source = await this.read(id), names = new Set((await this.list()).map((p) => p.name)), base = source.name.slice(0, 68);
    let copy = name ?? `${base} (Kopie)`;
    for (let i = 2; !name && names.has(copy); i++) copy = `${base} (Kopie ${i})`;
    await this.start({ ...source, id: await this.freeId(copy), name: copy, revision: 0 });
  }

  /** Verschiebt ein Projekt in den Unterordner für Gelöschtes. War es geöffnet, öffnet sich das zuletzt geänderte andere. */
  async delete(id: string): Promise<string> {
    await this.state.writing.catch(() => {});
    await this.read(id);
    const target = path.join(TRASH, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    await fs.mkdir(path.join(this.dir, TRASH), { recursive: true });
    await fs.rename(this.file(id), path.join(this.dir, target));
    if (id === this.project.id) {
      const rest = await this.list();
      if (rest.length) await this.open(rest[0].id);
      else await this.create('Meine Wohnung');
    }
    return target;
  }

  async open(id: string) {
    // Das geöffnete Projekt nicht neu laden, sonst ginge sein Verlauf verloren.
    if (id === this.project.id) return;
    const next = await this.read(id);
    this.state.undo = [];
    this.state.redo = [];
    this.state.project = next;
    for (const fn of this.listeners) fn(next);
    await this.remember();
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { emptyProject, type Project } from '../shared/model.ts';
import { CommandError, execute, type CommandCall, type ExecuteResult } from '../shared/commands.ts';

const HISTORY = 200;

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

  /** previous: Vorgänger beim Austausch des Codes im laufenden Betrieb, dessen Stand weitergilt. */
  constructor(dir: string, previous?: Store) {
    this.dir = dir;
    this.state = previous?.state ?? { project: emptyProject('leer', ''), undo: [], redo: [], writing: Promise.resolve() };
  }

  get project() {
    return this.state.project;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    const projects = await this.list();
    if (projects.length) await this.open(projects[0].id);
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
      await fs.writeFile(`${file}.tmp`, body);
      await fs.rename(`${file}.tmp`, file);
    });
    for (const fn of this.listeners) fn(p);
    await this.state.writing;
  }

  async run(calls: CommandCall[]): Promise<ExecuteResult> {
    const before = this.project, r = execute(before, calls);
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
    await this.commit({ ...p, revision: this.project.revision + 1 });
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

  async create(name: string) {
    const taken = new Set((await this.list()).map((p) => p.id));
    const base = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'projekt';
    let id = base;
    for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
    this.state.undo = [];
    this.state.redo = [];
    await this.commit(emptyProject(id, name));
  }

  async open(id: string) {
    let body: string;
    try {
      body = await fs.readFile(this.file(id), 'utf8');
    } catch {
      throw new CommandError('project_not_found', `Projekt "${id}" gibt es nicht.`, `Vorhanden: ${(await this.list()).map((p) => p.id).join(', ')}`);
    }
    this.state.undo = [];
    this.state.redo = [];
    this.state.project = JSON.parse(body);
    for (const fn of this.listeners) fn(this.project);
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';
import { emptyProject, type Project } from '../shared/model.ts';
import { CommandError, execute, type CommandCall, type ExecuteResult } from '../shared/commands.ts';

const HISTORY = 200;

/** Hält das geöffnete Projekt, speichert es als JSON-Datei und führt den Verlauf. */
export class Store {
  project!: Project;
  private undoStack: Project[] = [];
  private redoStack: Project[] = [];
  private listeners = new Set<(p: Project) => void>();
  private writing: Promise<void> = Promise.resolve();

  private dir: string;

  constructor(dir: string) {
    this.dir = dir;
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
    return { canUndo: this.undoStack.length > 0, canRedo: this.redoStack.length > 0 };
  }

  private file(id: string) {
    if (!/^[a-z0-9-]{1,60}$/.test(id)) throw new CommandError('project_not_found', `Projekt "${id}" gibt es nicht.`);
    return path.join(this.dir, `${id}.json`);
  }

  private async commit(p: Project) {
    this.project = p;
    const file = this.file(p.id), body = JSON.stringify(p, null, 2);
    // Schreibvorgänge der Reihe nach, jeweils über eine Zwischendatei.
    this.writing = this.writing.catch(() => {}).then(async () => {
      await fs.writeFile(`${file}.tmp`, body);
      await fs.rename(`${file}.tmp`, file);
    });
    for (const fn of this.listeners) fn(p);
    await this.writing;
  }

  async run(calls: CommandCall[]): Promise<ExecuteResult> {
    const before = this.project, r = execute(before, calls);
    this.undoStack.push(before);
    if (this.undoStack.length > HISTORY) this.undoStack.shift();
    this.redoStack = [];
    await this.commit(r.project);
    return r;
  }

  private async travel(from: Project[], to: Project[], message: string) {
    const p = from.pop();
    if (!p) throw new CommandError('nothing_to_do', message);
    to.push(this.project);
    await this.commit({ ...p, revision: this.project.revision + 1 });
  }
  undo = () => this.travel(this.undoStack, this.redoStack, 'Es gibt nichts rückgängig zu machen.');
  redo = () => this.travel(this.redoStack, this.undoStack, 'Es gibt nichts zu wiederholen.');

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
    this.undoStack = [];
    this.redoStack = [];
    await this.commit(emptyProject(id, name));
  }

  async open(id: string) {
    let body: string;
    try {
      body = await fs.readFile(this.file(id), 'utf8');
    } catch {
      throw new CommandError('project_not_found', `Projekt "${id}" gibt es nicht.`, `Vorhanden: ${(await this.list()).map((p) => p.id).join(', ')}`);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.project = JSON.parse(body);
    for (const fn of this.listeners) fn(this.project);
  }
}

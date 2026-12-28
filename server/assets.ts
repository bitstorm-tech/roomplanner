import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AssetLookup, AssetMeta } from '../shared/assets.ts';
import { CommandError } from '../shared/commands.ts';
import { missingAssetHint } from '../shared/guide.ts';
import type { Project, Vec3 } from '../shared/model.ts';
import { inspectGlb, MAX_BYTES } from './glb.ts';

const MAX_SOURCE = 200_000_000;

export interface AssetImport {
  file: string;
  name: string;
  description: string;
  size: { width: number; depth: number; height: number };
  source: string;
  sourceFile?: string;
  id?: string;
  newVersion?: boolean;
}

/** Pfad zu Blender auf diesem Rechner, sonst null. */
export function findBlender(): string | null {
  const known = [process.env.BLENDER_PATH, '/Applications/Blender.app/Contents/MacOS/Blender', Bun.which('blender')];
  return known.find((p) => p && existsSync(p)) ?? null;
}

const plain = (s: string) => s.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
const slug = (s: string) => plain(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
const words = (s: string) => plain(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1);

/**
 * Möbelkatalog, gemeinsam für alle Projekte: <Ordner>/<id>/<version>.glb mit Beschreibung (.json) und Quelldatei.
 * Er liegt im Datenordner und damit nicht im Repository.
 */
export class Assets implements AssetLookup {
  private index = new Map<string, AssetMeta[]>();
  private queue: Promise<unknown> = Promise.resolve();
  private dir: string;
  private trash: string;
  onChange: () => void = () => {};

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'assets');
    this.trash = path.join(dataDir, 'geloescht');
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true });
    const index = new Map<string, AssetMeta[]>();
    for (const e of await fs.readdir(this.dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const versions: AssetMeta[] = [];
      for (const f of await fs.readdir(path.join(this.dir, e.name))) {
        if (!/^\d+\.json$/.test(f)) continue;
        // Eine beschädigte Beschreibung darf den Start nicht verhindern.
        try { versions.push(JSON.parse(await fs.readFile(path.join(this.dir, e.name, f), 'utf8'))); } catch { console.error(`Katalogeintrag ${e.name}/${f} ist nicht lesbar`); }
      }
      if (versions.length) index.set(e.name, versions.sort((a, b) => a.version - b.version));
    }
    this.index = index;
  }

  /** Neueste Version jedes Modells. */
  latest(): AssetMeta[] {
    return [...this.index.values()].map((v) => v[v.length - 1]).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }

  versions = (id: string) => (this.index.get(id) ?? []).map((m) => m.version);

  get(id: string, version?: number): AssetMeta {
    const all = this.index.get(id);
    if (!all) {
      const near = this.search(id).similar.concat(this.search(id).matches).slice(0, 5).map((m) => m.id);
      throw new CommandError('asset_not_found', `Das Modell "${id}" gibt es im Möbelkatalog noch nicht.`, missingAssetHint(findBlender(), near));
    }
    const hit = version === undefined ? all[all.length - 1] : all.find((m) => m.version === version);
    if (!hit) throw new CommandError('asset_version_not_found', `Version ${version} von "${id}" gibt es nicht.`, `Vorhanden: ${all.map((m) => m.version).join(', ')}`);
    return hit;
  }

  /** matches: alle Suchwörter und Maße passen. similar: nur teilweise. */
  search(query = '', size: { width?: number; depth?: number; height?: number } = {}): { matches: AssetMeta[]; similar: AssetMeta[] } {
    const wanted = words(query), matches: AssetMeta[] = [], similar: AssetMeta[] = [];
    for (const m of this.latest()) {
      const text = words(`${m.id} ${m.name} ${m.description}`), joined = text.join(' ');
      // "Kleiderschrank" ist einem "Schrank" ähnlich, aber nicht dasselbe.
      const exact = wanted.filter((w) => joined.includes(w)).length, loose = wanted.filter((w) => text.some((t) => t.length > 3 && w.includes(t))).length;
      const fits = [size.width, size.depth, size.height].every((v, i) => v === undefined || Math.abs(v - m.size[i]) <= 0.03);
      if (exact === wanted.length && fits) matches.push(m);
      else if (!wanted.length || exact || loose) similar.push(m);
    }
    return { matches, similar };
  }

  /** Absolute Pfade, damit ein Agent auf diesem Rechner Modell und Quelldatei weiterverwenden kann. */
  files(m: AssetMeta) {
    const base = path.resolve(this.dir, m.id, String(m.version));
    return { model: `${base}.glb`, ...(m.sourceFile ? { source: `${base}.${m.sourceFile}` } : {}) };
  }

  /** Pfad zur Auslieferung. null, wenn es den Eintrag nicht gibt. */
  modelFile(id: string, version: number): string | null {
    const m = this.index.get(id)?.find((x) => x.version === version);
    return m ? this.files(m).model : null;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => {}).then(fn);
    this.queue = run;
    return run;
  }

  private async load(file: string, allowed: string[], limit: number): Promise<Buffer> {
    if (!path.isAbsolute(file)) throw new CommandError('file_not_found', `"${file}" ist kein absoluter Pfad.`, 'Den vollständigen Pfad auf diesem Rechner angeben, z. B. "/tmp/schrank.glb".');
    if (!allowed.includes(path.extname(file).toLowerCase())) throw new CommandError('wrong_file_type', `"${path.basename(file)}" hat die falsche Endung.`, `Erlaubt: ${allowed.join(', ')}`);
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile()) throw new CommandError('file_not_found', `Die Datei "${file}" gibt es nicht.`, 'Der Pfad muss auf dem Rechner liegen, auf dem der Raumplaner läuft.');
    if (stat.size > limit) throw new CommandError('file_too_large', `"${path.basename(file)}" ist größer als ${limit / 1e6} MB.`);
    return fs.readFile(file);
  }

  /** Höchste je gelöschte Version. Nummern werden nie neu vergeben, sonst zeigten Verlauf und Browser-Cache ein falsches Modell. */
  private async deletedVersion(id: string): Promise<number> {
    const folders = (await fs.readdir(this.trash).catch(() => [])).filter((d) => d.startsWith(`asset-${id}-`) && /^\d{4}-\d\d-\d\dT/.test(d.slice(id.length + 7)));
    const files = (await Promise.all(folders.map((d) => fs.readdir(path.join(this.trash, d))))).flat();
    return Math.max(0, ...files.map((f) => Number(/^(\d+)\.json$/.exec(f)?.[1] ?? 0)));
  }

  import(a: AssetImport): Promise<{ meta: AssetMeta; warnings: string[] }> {
    return this.exclusive(async () => {
      const id = a.id ?? slug(a.name), known = this.index.get(id);
      if (!id) throw new CommandError('id_required', 'Aus dem Namen lässt sich keine ID bilden.', 'id angeben.');
      if (known && !a.newVersion) throw new CommandError('id_taken', `Das Modell "${id}" gibt es schon.`, 'Ist es dasselbe Möbel in überarbeiteter Form, newVersion auf true setzen. Ist es ein anderes, eine eigene id vergeben.');
      if (!known && a.newVersion) throw new CommandError('asset_not_found', `Von "${id}" gibt es noch keine Version.`, 'Beim ersten Import newVersion weglassen.');
      const glb = await this.load(a.file, ['.glb'], MAX_BYTES), expected: Vec3 = [a.size.width, a.size.depth, a.size.height];
      const info = await inspectGlb(glb, expected), source = a.sourceFile ? await this.load(a.sourceFile, ['.py', '.blend'], MAX_SOURCE) : null;
      const meta: AssetMeta = {
        id, version: Math.max(known?.at(-1)?.version ?? 0, await this.deletedVersion(id)) + 1, name: a.name, description: a.description, size: info.size, source: a.source,
        triangles: info.triangles, bytes: glb.length, materials: info.materials, sourceFile: source ? (path.extname(a.sourceFile!).slice(1).toLowerCase() as 'py' | 'blend') : null, created: new Date().toISOString(),
      };
      const files = this.files(meta), base = path.resolve(this.dir, id, String(meta.version));
      await fs.mkdir(path.dirname(base), { recursive: true });
      await fs.writeFile(files.model, glb);
      if (source) await fs.writeFile(files.source!, source);
      // Die Beschreibung zuletzt: Erst sie macht den Eintrag gültig.
      await fs.writeFile(`${base}.json.tmp`, JSON.stringify(meta, null, 2));
      await fs.rename(`${base}.json.tmp`, `${base}.json`);
      this.index.set(id, [...(known ?? []), meta]);
      this.onChange();
      const warnings = [...info.warnings];
      if (!source) warnings.push('Ohne sourceFile lässt sich später keine Variante ableiten. Am besten das Blender-Skript mitgeben.');
      return { meta, warnings };
    });
  }

  /** Verschiebt ein Modell mit allen Versionen in den Ordner für Gelöschtes. */
  delete(id: string, projects: Project[]): Promise<string> {
    return this.exclusive(async () => {
      this.get(id);
      const users = projects.filter((p) => p.rooms.some((r) => r.furniture.some((f) => f.asset === id)));
      if (users.length) throw new CommandError('asset_in_use', `"${id}" steht noch in: ${users.map((p) => p.name).join(', ')}.`, 'Dort zuerst mit delete_furniture entfernen.');
      const name = `asset-${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await fs.mkdir(this.trash, { recursive: true });
      await fs.rename(path.join(this.dir, id), path.join(this.trash, name));
      this.index.delete(id);
      this.onChange();
      return path.join(path.basename(this.trash), name);
    });
  }
}

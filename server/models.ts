import fs from 'node:fs/promises';
import path from 'node:path';
import type { AssetInfo, FurnitureModel } from '../shared/assets.ts';
import { CommandError } from '../shared/commands.ts';
import { footprintProblem, resolveParams, validSize, type ParamSpecs, type ParamValues, type Resolved } from '../shared/models.ts';
import type { Model } from '../src/render/defineModel.ts';

const FILE = /^([a-z0-9][a-z0-9-]{0,39})\.ts$/;

interface Entry {
  file: string;
  /** Prüfsumme des zuletzt gelesenen Stands, auch wenn er Mängel hat. */
  seen: string;
  /** Letzter fehlerfreier Stand. Er bleibt nutzbar, während jemand an der Datei arbeitet. */
  good: { model: Model; version: string } | null;
  problems: string[];
}

/** Möbel als TypeScript-Dateien, eine je Möbel. Server und Browser bekommen denselben gebündelten Code. */
export class Models {
  readonly dir: string;
  /** So lange darf ein Modell in der Prüfung brauchen, in Millisekunden. */
  patience = 10_000;
  private entries = new Map<string, Entry>();
  /** Gebündelter Code je Prüfsumme. Ältere Stände bleiben abrufbar, bis alle Fenster umgestellt haben. */
  private bundles = new Map<string, string>();
  private signature = '';
  private running: Promise<boolean> | null = null;

  constructor(dir: string) {
    this.dir = path.resolve(dir);
  }

  ids = () => [...this.entries.keys()];
  bundle = (version: string) => this.bundles.get(version) ?? null;
  has = (id: string) => this.entries.has(id);
  file = (id: string) => this.entries.get(id)?.file ?? path.join(this.dir, `${id}.ts`);
  broken = () => [...this.entries].filter(([, e]) => e.problems.length).map(([id, e]) => ({ id, file: e.file, problems: e.problems }));

  list(): AssetInfo[] {
    return [...this.entries].flatMap(([id, e]) => {
      if (!e.good) return [];
      const { name, description, source, params } = e.good.model;
      return [{ id, version: e.good.version, name, description, source, params, ...this.measure(e.good.model, resolveParams(params)) }];
    });
  }

  /** Modell mit Werten. Neue Werte müssen stimmen; bei lenient fällt weg, was das Modell nicht kennt. */
  configure(id: string, params: ParamValues, lenient = false): FurnitureModel | null {
    const good = this.entries.get(id)?.good;
    if (!good) return null;
    const { model, version } = good, all = resolveParams(model.params, params, lenient);
    // Nur Abweichungen merken, damit geänderte Vorgaben auch bei aufgestellten Möbeln ankommen.
    const own = Object.fromEntries(Object.keys(params).filter((k) => Object.hasOwn(model.params, k) && all[k] === params[k]).map((k) => [k, all[k]]));
    return { asset: id, version, name: model.name, ...this.measure(model, all), ...(Object.keys(own).length ? { params: own } : {}) };
  }

  private measure(model: Model, params: Resolved<ParamSpecs>): Pick<FurnitureModel, 'size' | 'footprint'> {
    let size, footprint;
    try {
      size = model.size(params);
      footprint = model.footprint?.(params);
    } catch (e) {
      throw new CommandError('invalid_params', `Diese Werte passen nicht zusammen: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!validSize(size)) throw new CommandError('invalid_params', 'Mit diesen Werten ergeben sich keine gültigen Maße.');
    if (!model.footprint) return { size };
    const problem = footprintProblem(footprint, size);
    if (problem) throw new CommandError('invalid_params', problem);
    return { size, footprint };
  }

  /** Liest geänderte Dateien neu ein. true, wenn sich etwas geändert hat. Billig, solange nichts geändert wurde. */
  refresh(): Promise<boolean> {
    return (this.running ??= this.scan().finally(() => { this.running = null; }));
  }

  private async scan(): Promise<boolean> {
    // Auch Hilfsdateien in Unterordnern beachten; Möbel sind nur die Dateien direkt im Ordner.
    const names = (await fs.readdir(this.dir, { recursive: true }).catch(() => [] as string[])).filter((f) => f.endsWith('.ts')).sort();
    const stats = await Promise.all(names.map(async (f) => { const s = await fs.stat(path.join(this.dir, f)).catch(() => null); return `${f}:${s?.mtimeMs}:${s?.size}`; }));
    const signature = stats.join('|');
    if (signature === this.signature) return false;
    let changed = false;
    const own = names.filter((f) => !f.includes(path.sep)), present = new Set(own.map((f) => FILE.exec(f)?.[1] ?? f));
    for (const id of this.entries.keys()) if (!present.has(id)) { this.entries.delete(id); changed = true; }
    const fresh: { id: string; code: string; version: string }[] = [];
    await Promise.all(own.map(async (f) => {
      const file = path.join(this.dir, f), id = FILE.exec(f)?.[1];
      const report = (key: string, seen: string, problems: string[]) => {
        const old = this.entries.get(key);
        if (old?.seen === seen) return;
        this.entries.set(key, { file, seen, good: old?.good ?? null, problems });
        changed = true;
      };
      if (!id) return report(f, 'name', ['Der Dateiname wird zur Katalog-ID: nur Kleinbuchstaben, Ziffern und -, höchstens 40 Zeichen, Endung .ts.']);
      const r = await Bun.build({ entrypoints: [file], format: 'esm', target: 'browser', throw: false }).catch((e) => ({ success: false as const, logs: [e], outputs: [] }));
      if (!r.success) {
        const problems = r.logs.map((l: any) => `${l.message ?? l}${l.position ? ` (${path.basename(l.position.file)}, Zeile ${l.position.line})` : ''}`);
        return report(id, JSON.stringify(problems), problems);
      }
      const code = await r.outputs[0].text(), version = new Bun.CryptoHasher('sha256').update(code).digest('hex').slice(0, 12);
      if (code.length > 1_000_000) return report(id, version, ['Der Code ist über 1 MB groß. Three.js nicht importieren, sondern kit.THREE verwenden; nur "import type" ist erlaubt.']);
      if (this.entries.get(id)?.seen !== version) fresh.push({ id, code, version });
    }));
    const problems = await check(fresh, this.patience);
    for (const { id, code, version } of fresh) {
      const old = this.entries.get(id), found = problems.get(id)!, file = path.join(this.dir, `${id}.ts`);
      if (!found.length) {
        this.bundles.set(version, code);
        const { default: model } = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as { default: Model };
        this.entries.set(id, { file, seen: version, good: { model, version }, problems: [] });
      } else this.entries.set(id, { file, seen: version, good: old?.good ?? null, problems: found });
      changed = true;
    }
    this.signature = signature;
    return changed;
  }
}

/** Baut die Modelle probeweise in einem eigenen Prozess. Eine Endlosschleife im Modell hält so nicht den Server an. */
async function check(models: { id: string; code: string }[], patience: number): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  let rest = models;
  while (rest.length) {
    const run = Bun.spawn([process.execPath, path.join(import.meta.dir, 'checkModels.ts')], { stdin: new Blob([JSON.stringify(rest)]), stdout: 'pipe', stderr: 'pipe' });
    const errors = new Response(run.stderr).text();
    let timer = setTimeout(() => run.kill('SIGKILL'), patience), text = '';
    const decoder = new TextDecoder();
    for await (const chunk of run.stdout) {
      text += decoder.decode(chunk, { stream: true });
      const lines = text.split('\n');
      text = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith('{"id":')) continue;
        const r = JSON.parse(line) as { id: string; problems: string[] };
        out.set(r.id, r.problems);
        clearTimeout(timer);
        timer = setTimeout(() => run.kill('SIGKILL'), patience);
      }
    }
    const code = await run.exited, late = run.signalCode === 'SIGKILL';
    clearTimeout(timer);
    // Das erste Modell ohne Ergebnis hat den Prozess aufgehalten; die übrigen bekommen einen neuen Versuch.
    const stuck = rest.find((m) => !out.has(m.id));
    if (stuck) out.set(stuck.id, [late ? `Das Modell ist nach ${patience / 1000} Sekunden noch nicht fertig gebaut. Vermutlich eine Endlosschleife.` : `Die Prüfung ist abgebrochen (Code ${code}): ${(await errors).trim().slice(-300)}`]);
    rest = rest.filter((m) => !out.has(m.id));
  }
  return out;
}

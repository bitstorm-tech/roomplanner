import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { CommandError } from '../shared/commands.ts';
import type { Project } from '../shared/model.ts';
import { PHOTO_FILE, PHOTO_LIMIT, type Scan } from '../shared/scan.ts';

const MB = 1_000_000;
/** Größte angenommene Datei der iPhone-App. Üblich sind 10 bis 40 MB. */
export const SCAN_LIMIT = 300 * MB;

const HINT = 'Gebraucht wird die Datei mit der Endung .raumscan aus der iPhone-App.';
const invalid = (message: string) => new CommandError('invalid_scan', message, HINT);

/**
 * Fotos aus Raumscans. Der Dateiname ist die Prüfsumme des Inhalts, derselbe Scan belegt den Platz deshalb nur einmal.
 * Gelesene Fotos liegen im Ordner "neu", bis ein Projekt auf sie verweist. Der Start räumt ihn leer.
 */
export class Photos {
  private dir: string;
  private fresh: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'fotos');
    this.fresh = path.join(this.dir, 'neu');
  }

  async init() {
    await fs.rm(this.fresh, { recursive: true, force: true });
  }

  /** Liest eine Datei der iPhone-App, legt ihre Fotos ab und liefert die Argumente für import_scan. */
  async read(bytes: Uint8Array): Promise<Scan> {
    if (bytes.length > SCAN_LIMIT) throw invalid(`Die Datei ist größer als ${SCAN_LIMIT / MB} MB.`);
    // Frühere Versionen der App gaben nur die Maße als JSON aus.
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return parse(bytes);
    let files: Record<string, Uint8Array>, total = 0, count = 0;
    try {
      files = unzipSync(bytes, { filter: (f) => {
        if (!/^(scan\.json|fotos\.json|fotos\/[\w-]+\.jpg)$/.test(f.name)) return false;
        // Unkomprimierte Einträge packt fflate nach size aus, komprimierte nach originalSize.
        if (f.compression === 0 && f.size !== f.originalSize) throw new Error('Größe falsch');
        total += f.originalSize;
        if (total > SCAN_LIMIT || ++count > PHOTO_LIMIT + 2) throw new Error('zu groß');
        return true;
      } });
    } catch { throw invalid('Die Datei ist beschädigt oder unvollständig.'); }
    if (!files['scan.json']) throw invalid('Die Datei enthält keinen Raumscan.');
    const scan = parse(files['scan.json']), list = files['fotos.json'] ? (json(files['fotos.json']) as { photos?: unknown } | null)?.photos : [];
    if (!Array.isArray(list)) throw invalid('Die Liste der Fotos ist unlesbar.');
    if (!list.length) return scan;
    if (list.length > PHOTO_LIMIT) throw invalid(`Die Datei enthält mehr als ${PHOTO_LIMIT} Fotos.`);
    if (new Set(list.map((p) => p?.file)).size < list.length) throw invalid('Ein Foto steht doppelt in der Liste.');
    const photos: { file: string; data: Uint8Array }[] = [];
    // Nacheinander, damit viele Fotos den Rechner nicht auslasten.
    for (const p of list as { file: string }[]) {
      const data = files[`fotos/${p?.file}`];
      if (!data) throw invalid(`In der Datei fehlt das Foto "${p?.file}".`);
      if ((await sharp(data).metadata().catch(() => null))?.format !== 'jpeg') throw invalid(`Das Foto "${p.file}" ist beschädigt.`);
      photos.push({ ...p, file: `${crypto.createHash('sha256').update(data).digest('hex').slice(0, 24)}.jpg`, data });
    }
    await fs.mkdir(this.fresh, { recursive: true });
    for (const { file, data } of photos) if (!(await this.find(file))) await fs.writeFile(path.join(this.fresh, file), data);
    return { ...scan, photos: photos.map(({ data: _data, ...p }) => p) as Scan['photos'] };
  }

  /** Pfad eines Fotos, null, wenn es fehlt. */
  async find(file: string): Promise<string | null> {
    if (!PHOTO_FILE.test(file)) return null;
    // Zuletzt noch einmal: Das Foto kann währenddessen aus "neu" umgezogen sein.
    for (const dir of [this.dir, this.fresh, this.dir]) if (await fs.access(path.join(dir, file)).then(() => true, () => false)) return path.join(dir, file);
    return null;
  }

  /** Behält neue Fotos, auf die das Projekt verweist. */
  async keep(p: Project) {
    const fresh = await fs.readdir(this.fresh).catch(() => []);
    if (!fresh.length) return;
    const used = new Set(p.rooms.flatMap((r) => (r.photos ?? []).map((x) => x.file)));
    for (const f of fresh) if (used.has(f)) await fs.rename(path.join(this.fresh, f), path.join(this.dir, f));
  }

  /** Bild in der gewünschten Größe, ohne Angabe im Original. */
  async image(file: string, size?: number): Promise<Buffer> {
    const full = await this.find(file);
    if (!full) throw new CommandError('photo_not_found', `Das Foto "${file}" gibt es nicht.`, 'Dateinamen stehen in get_scene unter photos.');
    return size ? sharp(full).resize(size, size, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer() : fs.readFile(full);
  }
}

function json(bytes: Uint8Array): unknown {
  try { return JSON.parse(strFromU8(bytes)); } catch { return null; }
}

function parse(bytes: Uint8Array): Scan {
  const scan = json(bytes) as ({ format?: string } & Scan) | null;
  if (scan?.format !== 'raumplaner-scan') throw invalid('Die Datei ist kein Raumscan.');
  return scan;
}

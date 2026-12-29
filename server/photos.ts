import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { CommandError } from '../shared/commands.ts';
import type { PhotoCamera, Project } from '../shared/model.ts';
import { toPhoto, visiblePart, type Flat } from '../shared/photo.ts';
import { HOME_LIMIT, PHOTO_FILE, PHOTO_LIMIT, type HomeScan, type Scan } from '../shared/scan.ts';

const MB = 1_000_000;
/** Größte angenommene Datei der iPhone-App. Üblich sind 5 bis 20 MB je Raum. */
export const SCAN_LIMIT = 600 * MB;
/** Höchstzahl der Fotos einer Datei, auch wenn sie viele Räume enthält. */
const FILE_PHOTOS = 3000;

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

  /** Liest eine Datei der iPhone-App, legt ihre Fotos ab und liefert die Argumente für import_scan oder import_home. */
  async read(bytes: Uint8Array): Promise<Scan | HomeScan> {
    if (bytes.length > SCAN_LIMIT) throw invalid(`Die Datei ist größer als ${SCAN_LIMIT / MB} MB.`);
    // Frühere Versionen der App gaben nur die Maße als JSON aus.
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return parse(bytes);
    let files: Record<string, Uint8Array>, total = 0, count = 0;
    try {
      files = unzipSync(bytes, { filter: (f) => {
        if (!/^((scan|wohnung|fotos)\.json|fotos\/[\w-]+\.jpg)$/.test(f.name)) return false;
        // Unkomprimierte Einträge packt fflate nach size aus, komprimierte nach originalSize.
        if (f.compression === 0 && f.size !== f.originalSize) throw new Error('Größe falsch');
        total += f.originalSize;
        if (total > SCAN_LIMIT || ++count > FILE_PHOTOS + 3) throw new Error('zu groß');
        return true;
      } });
    } catch { throw invalid('Die Datei ist beschädigt oder unvollständig.'); }
    const lists = files['fotos.json'] ? json(files['fotos.json']) as { photos?: unknown; rooms?: { photos?: unknown }[] } | null : {};
    if (files['wohnung.json']) {
      const home = json(files['wohnung.json']) as HomeScan | null;
      if (home?.format !== 'raumplaner-wohnung' || !Array.isArray(home.rooms) || !home.rooms.length || home.rooms.some((r) => (r?.scan as { format?: string } | undefined)?.format !== 'raumplaner-scan')) throw invalid('Die Datei enthält keine lesbare Wohnung.');
      if (home.rooms.length > HOME_LIMIT) throw invalid(`Die Datei enthält mehr als ${HOME_LIMIT} Räume.`);
      if (lists === null || (lists.rooms !== undefined && (!Array.isArray(lists.rooms) || lists.rooms.length !== home.rooms.length))) throw invalid('Die Liste der Fotos ist unlesbar.');
      // Erst alles prüfen, dann ablegen: Eine fehlerhafte Datei hinterlässt keine Fotos.
      const found: Found[][] = [];
      for (let i = 0; i < home.rooms.length; i++) found.push(await this.check(files, lists.rooms ? lists.rooms[i]?.photos : []));
      await this.add(found.flat());
      return { ...home, rooms: home.rooms.map((r, i) => ({ ...r, scan: withPhotos(r.scan, found[i]) })) };
    }
    if (!files['scan.json']) throw invalid('Die Datei enthält keinen Raumscan.');
    const scan = parse(files['scan.json']), found = await this.check(files, files['fotos.json'] ? lists?.photos : []);
    await this.add(found);
    return withPhotos(scan, found);
  }

  /** Prüft die Fotos eines Raums und benennt sie nach ihrem Inhalt. */
  private async check(files: Record<string, Uint8Array>, list: unknown): Promise<Found[]> {
    if (!Array.isArray(list)) throw invalid('Die Liste der Fotos ist unlesbar.');
    if (list.length > PHOTO_LIMIT) throw invalid(`Die Datei enthält mehr als ${PHOTO_LIMIT} Fotos eines Raums.`);
    if (new Set(list.map((p) => p?.file)).size < list.length) throw invalid('Ein Foto steht doppelt in der Liste.');
    const photos: Found[] = [];
    // Nacheinander, damit viele Fotos den Rechner nicht auslasten.
    for (const p of list as { file: string }[]) {
      const data = files[`fotos/${p?.file}`];
      if (!data) throw invalid(`In der Datei fehlt das Foto "${p?.file}".`);
      if ((await sharp(data).metadata().catch(() => null))?.format !== 'jpeg') throw invalid(`Das Foto "${p.file}" ist beschädigt.`);
      photos.push({ ...p, file: `${crypto.createHash('sha256').update(data).digest('hex').slice(0, 24)}.jpg`, data });
    }
    return photos;
  }

  /** Legt neue Fotos ab, bis ein Projekt auf sie verweist. */
  private async add(photos: Found[]) {
    if (!photos.length) return;
    await fs.mkdir(this.fresh, { recursive: true });
    for (const { file, data } of photos) if (!(await this.find(file))) await fs.writeFile(path.join(this.fresh, file), data);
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

interface Found { file: string; data: Uint8Array }
const withPhotos = (scan: Scan, found: Found[]): Scan => (found.length ? { ...scan, photos: found.map(({ data: _data, ...p }) => p) as Scan['photos'] } : scan);

/** Farbe außerhalb des Fotos. */
const EMPTY = 128;

/** Entzerrt ein Foto auf eine ebene Fläche, sodass Maße ablesbar sind, und legt ein Raster in Metern darüber. */
export async function flatten(jpeg: Buffer, c: PhotoCamera, f: Flat, longest: number): Promise<{ image: Buffer; part: NonNullable<ReturnType<typeof visiblePart>> } | null> {
  const part = visiblePart(c, f);
  if (!part) return null;
  const { data, info } = await sharp(jpeg).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  // Die Kamera gilt für die Größe, in der die App das Foto aufgenommen hat.
  const kx = info.width / c.size[0], ky = info.height / c.size[1], wide = part.a[1] - part.a[0], high = part.b[1] - part.b[0];
  const scale = Math.min(longest / Math.max(wide, high), 1500), W = Math.max(1, Math.round(wide * scale)), H = Math.max(1, Math.round(high * scale)), out = Buffer.alloc(W * H * 3, EMPTY);
  for (let j = 0; j < H; j++)
    for (let i = 0; i < W; i++) {
      const a = part.a[0] + (i + 0.5) / scale, b = part.b[1] - (j + 0.5) / scale, q = f.on(a, b) ? toPhoto(c, f.at(a, b)) : null;
      if (!q) continue;
      const x = q[0] * kx - 0.5, y = q[1] * ky - 0.5, x0 = Math.floor(x), y0 = Math.floor(y);
      if (x0 < 0 || y0 < 0 || x0 + 1 >= info.width || y0 + 1 >= info.height) continue;
      const u = x - x0, v = y - y0, k = (y0 * info.width + x0) * 3, l = k + info.width * 3, o = (j * W + i) * 3;
      for (let n = 0; n < 3; n++) out[o + n] = (data[k + n] * (1 - u) + data[k + 3 + n] * u) * (1 - v) + (data[l + n] * (1 - u) + data[l + 3 + n] * u) * v;
    }
  return { image: await sharp(out, { raw: { width: W, height: H, channels: 3 } }).composite([{ input: Buffer.from(grid(part, scale, W, H)) }]).jpeg({ quality: 88 }).toBuffer(), part };
}

function grid(part: { a: [number, number]; b: [number, number] }, scale: number, W: number, H: number): string {
  // Feine Linien alle 10 cm, beschriftete alle 50 cm. Bei kleinen Ausschnitten jede.
  const all = Math.max(W, H) / scale < 1, lines: string[] = [];
  const each = ([from, to]: [number, number], draw: (n: number, strong: boolean) => void) => { for (let n = Math.ceil(from * 10 - 1e-6); n <= to * 10 + 1e-6; n++) draw(n, n % 5 === 0); };
  const line = (x1: number, y1: number, x2: number, y2: number, strong: boolean) => lines.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#00e5ff" stroke-width="${strong ? 2 : 1}" stroke-opacity="${strong ? 0.9 : 0.45}"/>`);
  const text = (x: number, y: number, n: number) => lines.push(`<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="18" font-weight="bold" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke">${(n / 10).toFixed(1)}</text>`);
  each(part.a, (n, strong) => { const x = (n / 10 - part.a[0]) * scale; line(x, 0, x, H, strong); if (strong || all) text(Math.min(x + 4, W - 34), H - 8, n); });
  each(part.b, (n, strong) => { const y = (part.b[1] - n / 10) * scale; line(0, y, W, y, strong); if (strong || all) text(4, Math.max(y - 5, 18), n); });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${lines.join('')}</svg>`;
}

/** Foto links, berechnetes Bild rechts, gleich groß. */
export async function sideBySide(photo: Buffer, image: Buffer, width: number, height: number): Promise<Buffer> {
  const gap = 8, fit = (b: Buffer) => sharp(b).resize(width, height, { fit: 'fill' }).toBuffer();
  return sharp({ create: { width: width * 2 + gap, height, channels: 3, background: '#ffffff' } }).composite([{ input: await fit(photo), left: 0, top: 0 }, { input: await fit(image), left: width + gap, top: 0 }]).jpeg({ quality: 88 }).toBuffer();
}

function json(bytes: Uint8Array): unknown {
  try { return JSON.parse(strFromU8(bytes)); } catch { return null; }
}

function parse(bytes: Uint8Array): Scan {
  const scan = json(bytes) as ({ format?: string } & Scan) | null;
  if (scan?.format !== 'raumplaner-scan') throw invalid('Die Datei ist kein Raumscan.');
  return scan;
}

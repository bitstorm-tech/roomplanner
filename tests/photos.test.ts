import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { Assets } from '../server/assets.ts';
import { Clients } from '../server/clients.ts';
import { flatten, Photos } from '../server/photos.ts';
import { Store } from '../server/store.ts';
import { createTools } from '../server/tools.ts';
import { execute, parseArgs, type CommandError } from '../shared/commands.ts';
import { wallFrame } from '../shared/geometry.ts';
import { emptyProject, type PhotoCamera, type Room, type Vec3 } from '../shared/model.ts';
import { flatSurface, photoPose, toPhoto } from '../shared/photo.ts';
import { PHOTO_LIMIT, type Scan } from '../shared/scan.ts';
import sharp from 'sharp';

// Die Datei stammt aus der iPhone-App: "swift test" in ios/Kern schreibt sie.
const FILE = path.join(import.meta.dir, 'beispiel.raumscan'), bytes = new Uint8Array(await fs.readFile(FILE));
let dir: string, data: string, photos: Photos, store: Store, tool: (name: string, args?: object) => Promise<any>;
const files = async (sub = '') => (await fs.readdir(path.join(data, 'fotos', sub)).catch(() => [])).filter((f) => f.endsWith('.jpg'));
const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as CommandError).code; } return null; };

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'raumplaner-'));
  data = path.join(dir, 'data');
  const assets = new Assets(data, path.join(dir, 'models'));
  await assets.init();
  photos = new Photos(data);
  await photos.init();
  store = new Store(data, undefined, assets, photos);
  await store.init();
  const tools = createTools(store, new Clients(''), assets, photos);
  tool = async (name, args = {}) => { const t = tools.find((x) => x.name === name)!, r = await t.run(parseArgs(t.input, args, name)); return { ...r.data, image: r.image }; };
});
afterEach(() => fs.rm(dir, { recursive: true }));

/** Bildpunkt einer Stelle im Raum. */
function project(c: PhotoCamera, p: Vec3) {
  const f = [c.right[1] * c.down[2] - c.right[2] * c.down[1], c.right[2] * c.down[0] - c.right[0] * c.down[2], c.right[0] * c.down[1] - c.right[1] * c.down[0]];
  const d = p.map((v, i) => v - c.position[i]), on = (a: number[]) => a.reduce((s, v, i) => s + v * d[i], 0);
  return [(on(c.right) / on(f)) * c.focal[0] + c.center[0], (on(c.down) / on(f)) * c.focal[1] + c.center[1]];
}
/** Wo die Kamera des ersten Fotos die Ecken des Raums sieht. Bewegt sich beides gemeinsam, bleibt das gleich. Die Ecke 3, an der sie steht, bleibt weg. */
const view = (room: Room) => room.points.filter((_, i) => i !== 2).map(([x, y]) => project(room.photos![0].camera!, [x, y, 1]));
const close = (a: number[][], b: number[][], digits: number) => a.forEach((p, i) => p.forEach((v, k) => expect(v / 1000).toBeCloseTo(b[i][k] / 1000, digits)));

describe('Raumscan mit Fotos', () => {
  it('legt ein neues Projekt mit dem Raum und seinen Fotos an', async () => {
    const before = store.project.id, { scan } = await tool('read_scan', { file: FILE });
    expect(scan.photos).toHaveLength(2);
    expect(await files()).toHaveLength(0);
    const r = await tool('create_project', { name: 'Neue Wohnung', scan });
    expect(store.project).toMatchObject({ name: 'Neue Wohnung', id: r.project.id });
    expect(store.project.id).not.toBe(before);
    expect(store.history.canUndo).toBe(false);
    const room = store.project.rooms[0];
    expect(r.changed[0]).toBe(room.id);
    expect(room.photos!.map((p) => p.surfaces)).toEqual([['floor', `${room.id}.w1`], [room.openings[0].id]]);
    expect(room.floor.material).toBe('concrete');
    // Erst jetzt gehören die Bilder zu einem Projekt.
    expect((await files()).sort()).toEqual(room.photos!.map((p) => p.file).sort());
    expect(await files('neu')).toHaveLength(0);
    expect((await tool('get_scene')).rooms[0].photos[1]).toEqual({ file: room.photos![1].file, surfaces: [room.openings[0].id], camera: false });
    expect((await tool('get_photo', { file: room.photos![1].file })).image.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  });

  it('legt bei einem unbrauchbaren Scan kein Projekt an', async () => {
    const before = store.project, { scan } = await tool('read_scan', { file: FILE });
    expect(await code(tool('create_project', { name: 'X', scan: { ...scan, corners: scan.corners.slice(1) } }))).toBe('invalid_scan');
    expect(await code(tool('create_project', { name: 'X', scan: { ...scan, photos: [{ ...scan.photos[0], surfaces: ['wall99'] }] } }))).toBe('invalid_scan');
    expect(store.project).toBe(before);
    expect(await store.list()).toHaveLength(1);
  });

  it('nimmt die Kameras mit, wenn sich der Raum bewegt', async () => {
    const { scan } = await tool('read_scan', { file: FILE });
    await store.create('A', scan);
    const start = view(store.project.rooms[0]);
    await tool('update_room', { room: store.project.rooms[0].id, rotate: 37, moveTo: [12, -3] });
    close(view(store.project.rooms[0]), start, 2);
    // Zweiter Scan desselben Raums auf den gedrehten: neue Fotos an derselben Stelle.
    await tool('replace_with_scan', { room: store.project.rooms[0].id, scan: { ...scan, photos: scan.photos.slice(0, 1) } });
    const room = store.project.rooms[0];
    expect(room.photos).toHaveLength(1);
    expect(room.photos![0].surfaces).toEqual(['floor', `${room.id}.w1`]);
    close(view(room), start, 1);
    expect(wallFrame(room, 0).length).toBeGreaterThan(0);
  });

  it('ordnet Öffnungen beim Ersetzen den vorhandenen zu und behält Fotos, wenn der Scan keine hat', async () => {
    const { scan } = await tool('read_scan', { file: FILE }), { photos: _photos, ...bare } = scan;
    await store.create('A', bare);
    const id = store.project.rooms[0].id;
    expect(store.project.rooms[0].photos).toBeUndefined();
    await tool('replace_with_scan', { room: id, scan });
    const { photos: list, openings } = store.project.rooms[0];
    expect(list![1].surfaces).toEqual([openings.find((o) => o.wall === `${id}.w${scan.openings[0].wall}`)!.id]);
    await tool('replace_with_scan', { room: id, scan: bare });
    expect(store.project.rooms[0].photos).toEqual(list);
  });

  it('vergisst Fotos, die zu keinem Projekt gekommen sind, beim nächsten Start', async () => {
    await photos.read(bytes);
    expect(await files('neu')).toHaveLength(2);
    await photos.init();
    expect(await files('neu')).toHaveLength(0);
  });

  it('nimmt auch Dateien früherer Versionen der App', async () => {
    const old = new Uint8Array(await fs.readFile(path.join(import.meta.dir, 'beispiel.raumscan.json')));
    expect(execute(store.project, [{ command: 'import_scan', args: await photos.read(old) }]).project.rooms).toHaveLength(1);
  });

  it('lehnt beschädigte und fremde Dateien ab', async () => {
    const parts = unzipSync(bytes), pack = (change: Record<string, Uint8Array | undefined>) => zipSync(Object.fromEntries(Object.entries({ ...parts, ...change }).filter(([, v]) => v)) as Record<string, Uint8Array>);
    // Neu gepackt, diesmal mit Kompression, bleibt die Datei lesbar.
    expect(((await photos.read(pack({}))) as Scan).photos).toHaveLength(2);
    expect(await code(photos.read(bytes.slice(0, 2000)))).toBe('invalid_scan');
    expect(await code(photos.read(strToU8('Hallo')))).toBe('invalid_scan');
    expect(await code(photos.read(pack({ 'scan.json': undefined })))).toBe('invalid_scan');
    expect(await code(photos.read(pack({ 'fotos/002.jpg': undefined })))).toBe('invalid_scan');
    expect(await code(photos.read(pack({ 'fotos/002.jpg': strToU8('kein Bild') })))).toBe('invalid_scan');
    const list = JSON.parse(strFromU8(parts['fotos.json']));
    list.photos[0].file = '../../scan.json';
    expect(await code(photos.read(pack({ 'fotos.json': strToU8(JSON.stringify(list)) })))).toBe('invalid_scan');
    expect(await code(photos.image('../a.jpg'))).toBe('photo_not_found');
    expect(await code(tool('read_scan', { file: path.join(dir, 'fehlt.raumscan') }))).toBe('file_not_found');
  });

  it('lehnt Dateien ab, die mehr Platz oder Arbeit brauchen, als sie angeben', async () => {
    // Unkomprimierter Eintrag, der im Verzeichnis am Ende der Datei eine zu kleine Größe behauptet.
    const lie = Buffer.from(bytes), entry = lie.lastIndexOf('fotos/001.jpg') - 46;
    expect(lie.readUInt32LE(entry)).toBe(0x02014b50);
    expect(lie.readUInt16LE(entry + 10)).toBe(0);
    lie.writeUInt32LE(0, entry + 24);
    expect(await code(photos.read(new Uint8Array(lie)))).toBe('invalid_scan');

    const parts = unzipSync(bytes), photo = JSON.parse(strFromU8(parts['fotos.json'])).photos[0];
    const pack = (names: string[]) => zipSync({ 'scan.json': parts['scan.json'], 'fotos.json': strToU8(JSON.stringify({ photos: names.map((file) => ({ ...photo, file })) })), ...Object.fromEntries(names.map((n) => [`fotos/${n}`, parts['fotos/001.jpg']])) });
    const names = Array.from({ length: PHOTO_LIMIT + 1 }, (_, i) => `${i}.jpg`);
    expect(((await photos.read(pack(names.slice(1)))) as Scan).photos).toHaveLength(PHOTO_LIMIT);
    expect(await code(photos.read(pack(names)))).toBe('invalid_scan');
    expect(await code(photos.read(pack(['1.jpg', '1.jpg'])))).toBe('invalid_scan');
  });
});

describe('Fotos auswerten', () => {
  const room = execute(emptyProject('t', 'T'), [{ command: 'create_room', args: { name: 'R', id: 'r', size: { width: 3, depth: 3 }, height: 2.5 } }]).project.rooms[0];
  // Kamera in der Raummitte, schräg nach rechts unten auf die Nordwand gerichtet und leicht verdreht gehalten.
  const unit = (v: Vec3) => { const l = Math.hypot(...v); return v.map((x) => x / l) as Vec3; }, x3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = unit([0.3, 1, -0.25]), right = unit(x3(forward, unit([0.1, 0, 1]))), down = x3(forward, right);
  const camera: PhotoCamera = { position: [1.4, 1, 1.6], right, down, focal: [360, 360], center: [239.5, 319.5], size: [480, 640] };

  it('blicken aus derselben Kameraposition wie das Foto', () => {
    const p = photoPose(camera), [u, v] = toPhoto(camera, p.target)!;
    expect(u).toBeCloseTo(239.5);
    expect(v).toBeCloseTo(319.5);
    expect(p.fov).toBeCloseTo((2 * Math.atan(320 / 360) * 180) / Math.PI);
    // "Oben" liegt senkrecht über der Bildmitte, auch bei verdrehter Kamera.
    const above = toPhoto(camera, p.target.map((q, i) => q + p.up![i] * 0.1) as Vec3)!;
    expect(above[0]).toBeCloseTo(239.5);
    expect(above[1]).toBeLessThan(319.5);
    expect(toPhoto(camera, [1.4, 0, 1.6])).toBeNull();
  });

  it('zeigen eine Wand entzerrt im richtigen Maßstab', async () => {
    // Foto einer Wand, die bis 1,2 m rot ist, links von 1,5 m dunkel und rechts davon hell.
    const px = Buffer.alloc(480 * 640 * 3);
    for (let v = 0; v < 640; v++) for (let u = 0; u < 480; u++) {
      const d = forward.map((f, i) => f + (right[i] * (u - 239.5)) / 360 + (down[i] * (v - 319.5)) / 360), t = (3 - 1) / d[1], x = 1.4 + d[0] * t, z = 1.6 + d[2] * t, o = (v * 480 + u) * 3;
      px[o] = z < 1.2 ? 220 : 0; px[o + 2] = x < 1.5 ? 40 : 200;
    }
    const jpeg = await sharp(px, { raw: { width: 480, height: 640, channels: 3 } }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
    const flat = (await flatten(jpeg, camera, flatSurface(room, 'r.w2'), 1000))!, { data, info } = await sharp(flat.image).raw().toBuffer({ resolveWithObject: true }), { a, b } = flat.part;
    // Neben den Rasterlinien ablesen.
    const at = (s: number, h: number) => { const i = (Math.floor(((b[1] - h) / (b[1] - b[0])) * info.height) * info.width + Math.floor(((s - a[0]) / (a[1] - a[0])) * info.width)) * 3; return [data[i] > 110, data[i + 2] > 120]; };
    expect(at(1.45, 1.17)).toEqual([true, false]);
    expect(at(1.45, 1.23)).toEqual([false, false]);
    expect(at(1.55, 1.17)).toEqual([true, true]);
    expect(at(1.55, 1.23)).toEqual([false, true]);
    expect(await flatten(jpeg, camera, flatSurface(room, 'r.w4'), 1000)).toBeNull();
  });

  it('lehnen Kameras mit unmöglicher Bildgröße ab, auch in gespeicherten Projekten', async () => {
    const { scan } = await tool('read_scan', { file: FILE }), [first, second] = scan.photos;
    const bad: Partial<PhotoCamera>[] = [{ size: [-5000, 1] }, { size: [0, 0] }, { size: [1e9, 1e9] }, { size: [20000, 1] }, { size: [1440.5, 1920] }, { focal: [0, 0] }, { focal: [-1400, 1400] }];
    for (const x of bad) expect(await code(tool('create_project', { name: 'X', scan: { ...scan, photos: [{ ...first, camera: { ...first.camera, ...x } }, second] } }))).toBe('invalid_arguments');
    await tool('create_project', { name: 'Neu', scan });
    const photo = store.project.rooms[0].photos![0], good = photo.camera!;
    for (const x of bad) {
      photo.camera = { ...good, ...x };
      expect(await code(tool('compare_photo', { file: photo.file }))).toBe('photo_camera_invalid');
      expect(await code(tool('get_photo', { file: photo.file, surface: 'floor' }))).toBe('photo_camera_invalid');
    }
  });

  it('melden Fotos ohne Kamera und unbekannte Flächen verständlich', async () => {
    const { scan } = await tool('read_scan', { file: FILE });
    await tool('create_project', { name: 'Neu', scan });
    const [first, second] = store.project.rooms[0].photos!;
    expect((await tool('get_photo', { file: first.file, surface: 'floor' })).shown).toBeDefined();
    expect(await code(tool('get_photo', { file: second.file, surface: 'floor' }))).toBe('photo_without_camera');
    expect(await code(tool('compare_photo', { file: second.file }))).toBe('photo_without_camera');
    expect(await code(tool('get_photo', { file: first.file, surface: 'quatsch' }))).toBe('surface_not_found');
    expect(await code(tool('compare_photo', { file: 'fehlt.jpg' }))).toBe('photo_not_found');
  });
});

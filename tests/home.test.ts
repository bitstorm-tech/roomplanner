import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { Assets } from '../server/assets.ts';
import { Clients } from '../server/clients.ts';
import { Photos } from '../server/photos.ts';
import { Store } from '../server/store.ts';
import { createTools } from '../server/tools.ts';
import { execute, parseArgs, type CommandError } from '../shared/commands.ts';
import { neighborsOf, wallFrame, wallHoles } from '../shared/geometry.ts';
import { emptyProject, type Project, type Vec2 } from '../shared/model.ts';
import { layoutHome, type HomeScan, type Scan } from '../shared/scan.ts';

// Die Datei stammt aus der iPhone-App: "swift test" in ios/Kern schreibt sie.
const FILE = path.join(import.meta.dir, 'wohnung.raumscan');

type Hole = [type: 'door' | 'window' | 'passage', wall: number, offset: number, width: number];
/** Raum an seinem Platz im Grundriss, von der App in eigene Koordinaten gelegt. angle und d sind Fehler der Aufnahme. */
const room = (name: string, points: Vec2[], holes: Hole[] = [], { angle = 0, d = [0, 0] as Vec2, floor = 0 } = {}) => {
  const [x, y] = points[0], corners = points.map(([a, b]): Vec2 => [a - x, b - y]);
  const scan = { format: 'raumplaner-scan', version: 1, name, height: 2.5, corners, walls: corners.map(() => ({ scanned: 2 })), openings: holes.map(([type, wall, offset, width]) => ({ type, wall, offset, width, height: type === 'window' ? 1 : 2, sill: type === 'window' ? 1 : 0 })) };
  return { at: [x + d[0], y + d[1]] as Vec2, angle, floor, scan: scan as Scan };
};
const home = (...rooms: HomeScan['rooms']) => ({ format: 'raumplaner-wohnung' as const, version: 1, name: 'W', rooms });
/** Dieselbe Wohnung, wie sie schräg im Koordinatensystem der Aufnahme liegt. */
const tilt = (h: ReturnType<typeof home>, r: number) => ({ ...h, rooms: h.rooms.map((x) => ({ ...x, angle: x.angle + r, at: [x.at[0] * Math.cos(r) - x.at[1] * Math.sin(r), x.at[0] * Math.sin(r) + x.at[1] * Math.cos(r)] as Vec2 })) });
const load = (scan: object, p: Project = emptyProject('t', 'Test')) => execute(p, [{ command: 'import_home', args: { scan } }]);
const box = (x: number, y: number, w: number, h: number): Vec2[] => [[x, y], [x, y + h], [x + w, y + h], [x + w, y]];
const gap = (p: Project, a: number, b: number) => p.rooms[a].walls.flatMap((_, i) => neighborsOf(p, p.rooms[a], i)).find((n) => n.room.id === p.rooms[b].id)?.gap;

const flat = (o = {}) => home(
  room('Flur', box(0, 0, 5, 1.2), [['passage', 2, 0.8, 0.8], ['passage', 2, 3.15, 0.9], ['door', 1, 0.1, 0.95]]),
  room('Bad', box(0, 1.32, 2, 2.08), [['door', 4, 0.4, 0.78], ['window', 2, 0.6, 0.8]], o),
  room('Zimmer', box(2.12, 1.32, 2.88, 3.68), [['door', 4, 0.96, 0.88], ['window', 2, 0.6, 1.6]]),
);

describe('Wohnung aus mehreren Räumen', () => {
  it('stellt die Räume gerade und mit ihren Zwischenwänden nebeneinander', () => {
    for (const angle of [0, 0.3, -0.6, 2.5]) {
      const { project: p } = load(tilt(flat(), angle));
      expect(p.rooms.map((r) => r.name)).toEqual(['Flur', 'Bad', 'Zimmer']);
      for (const r of p.rooms) r.points.forEach((_, i) => { const { dir } = wallFrame(r, i); expect(Math.min(Math.abs(dir[0]), Math.abs(dir[1]))).toBeLessThan(1e-3); });
      for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) expect(gap(p, a, b)).toBeCloseTo(0.12, 3);
    }
  });

  it('baut Türen zwischen zwei Räumen nur einmal ein, auch wenn einer nur einen Durchgang sieht', () => {
    const { project: p, warnings } = load(flat()), [hall, bath, room] = p.rooms;
    expect(hall.openings.map((o) => o.type)).toEqual(['door']);
    expect(bath.openings.map((o) => o.type)).toEqual(['door', 'window']);
    expect(room.openings.map((o) => o.type)).toEqual(['door', 'window']);
    expect(wallHoles(p, hall, 1).map((h) => h.opening.id).sort()).toEqual([bath.openings[0].id, room.openings[0].id].sort());
    expect(warnings).toEqual([]);
  });

  it('gleicht kleine Fehler der Aufnahme aus', () => {
    // Das Bad liegt 2° schräg und ragt 9 cm in den Flur.
    const { project: p, notes } = load(flat({ angle: 0.035, d: [0.02, -0.21] }));
    expect(gap(p, 0, 1)!).toBeGreaterThan(0.0599);
    expect(notes.join('\n')).toContain('"Flur" und "Bad" lagen im Scan zu nah beieinander');
    expect(p.rooms[1].openings).toHaveLength(2);
    expect(p.rooms[0].openings).toHaveLength(1);
  });

  it('lässt wirklich schräge Räume schräg und sagt es', () => {
    const { notes } = load(home(room('Halle', box(0, 0, 8, 6)), room('Erker', box(9, 0, 2, 2), [], { angle: 0.35 })));
    expect(notes.join('\n')).toContain('"Erker" steht im Scan um 20° schräg');
  });

  it('trennt Etagen und stellt neben die Wohnung, was sich überschneidet', () => {
    const { points, notes } = layoutHome(home(room('A', box(0, 0, 4, 4)), room('B', box(4.1, 0, 4, 4)), room('Oben', box(0, 0, 3, 3), [], { floor: 2.8 }), room('Quer', box(1, 1, 2, 2))));
    expect(notes.join('\n')).toContain('2 Etagen');
    expect(notes.join('\n')).toContain('"Quer" überschneidet sich im Scan mit "A"');
    const left = points.map((p) => Math.min(...p.map((q) => q[0])));
    expect(left[0]).toBe(0);
    expect(left[1]).toBeCloseTo(4.1, 3);
    expect(left[2]).toBeCloseTo(9.1, 3);
    expect(left[3]).toBeCloseTo(13.1, 3);
  });

  it('lässt vorhandene Räume in Ruhe und ist ein einziger Schritt', () => {
    const before = execute(emptyProject('t', 'T'), [{ command: 'create_room', args: { name: 'Alt', size: { width: 3, depth: 3 } } }]).project, p = load(flat(), before).project;
    expect(p.rooms[0]).toEqual(before.rooms[0]);
    expect(Math.min(...p.rooms.slice(1).flatMap((r) => r.points.map((q) => q[0])))).toBeCloseTo(4, 3);
  });

  it('lehnt widersprüchliche Dateien ab', () => {
    const code = (h: object) => { try { load(h); } catch (e) { return (e as CommandError).code; } return null; };
    const bad = flat();
    bad.rooms[1].scan.openings[0].wall = 9;
    expect(code(bad)).toBe('invalid_scan');
    expect(code({ ...flat(), rooms: [] })).toBe('invalid_arguments');
    expect(code({ ...flat(), version: 2 })).toBe('invalid_arguments');
    expect(code(home({ ...room('A', box(0, 0, 3, 3)), angle: 1e9 }))).toBe('invalid_arguments');
  });
});

describe('Datei der App mit einer Wohnung', () => {
  let dir: string, store: Store, photos: Photos, tool: (name: string, args?: object) => Promise<any>;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'raumplaner-'));
    const data = path.join(dir, 'data'), assets = new Assets(data, path.join(dir, 'models'));
    await assets.init();
    photos = new Photos(data);
    await photos.init();
    store = new Store(data, undefined, assets, photos);
    await store.init();
    const tools = createTools(store, new Clients(''), assets, photos);
    tool = async (name, args = {}) => { const t = tools.find((x) => x.name === name)!; return (await t.run(parseArgs(t.input, args, name))).data; };
  });
  afterAll(() => fs.rm(dir, { recursive: true }));
  const code = async (p: Promise<unknown>) => { try { await p; } catch (e) { return (e as CommandError).code; } return null; };

  it('ergibt ein Projekt mit allen Räumen, Türen und Fotos', async () => {
    const { home } = await tool('read_scan', { file: FILE });
    expect(home.rooms.map((r: any) => [r.room, r.name, r.openings, r.photos])).toEqual([[1, 'Flur', 3, 0], [2, 'Bad', 2, 1], [3, 'Zimmer', 2, 0]]);
    await tool('create_project', { name: 'Neu', file: FILE });
    const [hall, bath, room] = store.project.rooms;
    for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) expect(gap(store.project, a, b)).toBeCloseTo(0.12, 2);
    expect([hall, bath, room].map((r) => r.openings.length)).toEqual([1, 2, 2]);
    expect(await photos.find(bath.photos![0].file)).not.toBeNull();
    // Die Kamera stand 1 m von der linken und 1,08 m von der unteren Wand des Bads.
    const { position } = bath.photos![0].camera!, x = Math.min(...bath.points.map((p) => p[0])), y = Math.min(...bath.points.map((p) => p[1]));
    expect(position[0] - x).toBeCloseTo(1, 2);
    expect(position[1] - y).toBeCloseTo(1.08, 2);
    expect(position[2]).toBeCloseTo(1.5, 2);
  });

  it('lässt sich ins geöffnete Projekt übernehmen, auch nur mit einem Raum', async () => {
    await tool('create_project', { name: 'Leer' });
    await tool('import_home', { file: FILE });
    expect(store.project.rooms).toHaveLength(3);
    const { scan } = await tool('read_scan', { file: FILE, room: 2 });
    expect(scan.name).toBe('Bad');
    await tool('replace_with_scan', { room: store.project.rooms[1].id, scan });
    expect(store.project.rooms).toHaveLength(3);
    expect(await code(tool('read_scan', { file: FILE, room: 4 }))).toBe('room_not_found');
    expect(await code(tool('import_home', {}))).toBe('file_required');
    expect(await code(tool('create_project', { name: 'X', file: '' }))).toBe('file_not_found');
    expect(await code(tool('import_home', { file: path.join(import.meta.dir, 'beispiel.raumscan') }))).toBe('invalid_scan');
  });

  it('weist beschädigte Dateien ab, ohne Fotos zu hinterlassen', async () => {
    const files = unzipSync(new Uint8Array(await fs.readFile(FILE))), fresh = async () => (await fs.readdir(path.join(dir, 'data', 'fotos', 'neu')).catch(() => [])).length, before = await fresh();
    const zip = (change: (home: any, list: any) => void) => {
      const home = JSON.parse(strFromU8(files['wohnung.json'])), list = JSON.parse(strFromU8(files['fotos.json']));
      change(home, list);
      return photos.read(zipSync({ ...files, 'wohnung.json': strToU8(JSON.stringify(home)), 'fotos.json': strToU8(JSON.stringify(list)) }));
    };
    for (const change of [(h: any) => { h.rooms = []; }, (h: any) => { h.rooms[0] = null; }, (h: any) => { h.rooms = Array(61).fill(h.rooms[0]); }, (_: any, l: any) => { l.rooms.pop(); }, (_: any, l: any) => { l.rooms[2].photos = [{ file: 'fehlt.jpg' }]; }, (_: any, l: any) => { l.rooms = 'x'; }]) expect(await code(zip(change))).toBe('invalid_scan');
    expect(await fresh()).toBe(before);
  });
});

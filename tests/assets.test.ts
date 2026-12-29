import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Assets } from '../server/assets.ts';
import { Clients } from '../server/clients.ts';
import { Photos } from '../server/photos.ts';
import { Store } from '../server/store.ts';
import { createTools } from '../server/tools.ts';
import { parseArgs, type CommandCall } from '../shared/commands.ts';
import { describeProject } from '../shared/describe.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { furnitureAt, wallBehind } from '../shared/furniture.ts';
import { markerPlace } from '../shared/markers.ts';
import type { Footprint } from '../shared/model.ts';
import { resolveView } from '../shared/camera.ts';

type Box = { min: number[]; max: number[] };
/** GLB mit einem Quader je Eintrag, Koordinaten wie in Blender (x, y, z). */
function glb(boxes: Box[], change: (json: any) => void = () => {}): Buffer {
  const points: number[] = [], json: any = { asset: { version: '2.0' }, scenes: [{ nodes: boxes.map((_, i) => i) }], nodes: [], meshes: [], materials: [{ name: 'Eiche' }], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
  boxes.forEach(({ min, max }, i) => {
    const corner = (k: number) => [k & 1 ? max[0] : min[0], k & 4 ? max[2] : min[2], -(k & 2 ? max[1] : min[1])];
    const faces = [0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6].flatMap(corner);
    json.bufferViews.push({ buffer: 0, byteOffset: points.length * 4, byteLength: faces.length * 4 });
    points.push(...faces);
    json.accessors.push({ bufferView: i, componentType: 5126, count: 12, type: 'VEC3' });
    json.meshes.push({ primitives: [{ attributes: { POSITION: i, NORMAL: i }, material: 0 }] });
    json.nodes.push({ name: `Teil ${i + 1}`, mesh: i });
  });
  json.buffers[0].byteLength = points.length * 4;
  change(json);
  const text = Buffer.from(JSON.stringify(json)), body = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 32)]), bin = Buffer.from(new Float32Array(points).buffer);
  const u32 = (...v: number[]) => Buffer.from(new Uint32Array(v).buffer);
  return Buffer.concat([u32(0x46546c67, 2, 28 + body.length + bin.length, body.length, 0x4e4f534a), body, u32(bin.length, 0x004e4942), bin]);
}
const cabinet = (w = 1, d = 0.6, h = 2) => glb([{ min: [-w / 2, -d, 0], max: [w / 2, 0, h] }]);
const SIZE = { width: 1, depth: 0.6, height: 2 };

let dir: string, assets: Assets, store: Store, tool: (name: string, args?: object) => Promise<any>;
const file = async (name: string, data: Buffer | string) => { const f = path.join(dir, name); await fs.writeFile(f, data); return f; };
const add = async (more: object = {}, data = cabinet()) => tool('import_asset', { file: await file('m.glb', data), name: 'Schrank Eiche', description: 'Zwei Türen', size: SIZE, source: 'Aufmaß', ...more });
const run = (...calls: [string, object][]) => store.run(calls.map(([command, args]): CommandCall => ({ command, args })));
const failure = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string; hint: string }; } throw new Error('Fehler erwartet'); };

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'raumplaner-'));
  assets = new Assets(path.join(dir, 'data'), path.join(dir, 'models'));
  await assets.init();
  store = new Store(path.join(dir, 'data'), undefined, assets);
  await store.init();
  const tools = createTools(store, new Clients(''), assets, new Photos(path.join(dir, 'data')));
  tool = async (name, args = {}) => { const t = tools.find((x) => x.name === name)!; return (await t.run(parseArgs(t.input, args, name))).data; };
  await run(['create_room', { name: 'A', id: 'a', size: { width: 4, depth: 3 } }], ['add_opening', { type: 'door', wall: 'a.w4', id: 'tuer', offset: 0.2 }]);
});
afterEach(() => fs.rm(dir, { recursive: true }));

describe('Hinweise für Agenten', () => {
  it('erklärt bei leerer Suche und beim Aufstellen, dass erst modelliert werden muss', async () => {
    const { assets: none, nextStep } = await tool('list_assets', { query: 'Schrank' });
    expect(none).toEqual([]);
    const e = await failure(tool('place_asset', { asset: 'schrank', wall: 'a.w2' }));
    expect(e.code).toBe('asset_not_found');
    for (const text of [nextStep, e.hint]) for (const word of ['get_asset_guide', 'Blender', 'import_asset', 'place_asset']) expect(text).toContain(word);
    expect(store.project.rooms[0].furniture).toEqual([]);
  });

  it('trennt Treffer von ähnlichen Modellen', async () => {
    await add();
    expect((await tool('list_assets', { query: 'schrank eiche', size: { width: 1.01 } })).assets).toHaveLength(1);
    const wrong = await tool('list_assets', { query: 'schrank', size: { width: 1.2 } });
    expect([wrong.assets.length, wrong.similar[0].id]).toEqual([0, 'schrank-eiche']);
    expect(wrong.nextStep).toContain('nur nach Rückfrage');
    expect((await tool('list_assets', { query: 'Kleiderschrank' })).similar).toHaveLength(1);
    expect((await tool('list_assets', { query: 'Sofa' })).similar).toHaveLength(0);
  });
});

describe('Import', () => {
  it('übernimmt die geprüfte Stellfläche einer GLB-Version bis zum Aufstellen', async () => {
    const footprint: Footprint = { points: [[-0.5, 0], [0.5, 0], [0.5, 0.6], [0, 0.6], [-0.5, 0.3]], frontEdge: 3 };
    expect((await failure(add({ footprint: { ...footprint, frontEdge: 5 } }))).code).toBe('asset_invalid');
    expect((await add({ footprint })).asset.footprint).toEqual(footprint);
    await add({ newVersion: true });
    await tool('place_asset', { asset: 'schrank-eiche', version: 1, wall: 'a.w2' });
    expect(store.project.rooms[0].furniture[0].footprint).toEqual(footprint);
    await tool('update_furniture', { furniture: 'a.schrank-eiche', version: 2 });
    expect(store.project.rooms[0].furniture[0].footprint).toBeUndefined();
  });

  it('nimmt ein maßhaltiges Modell mit Quelldatei auf, auch über einen Neustart', async () => {
    const r = await add({ sourceFile: await file('m.py', 'W = 1') });
    expect(r.asset).toMatchObject({ id: 'schrank-eiche', version: 1, size: SIZE });
    expect(r.warnings).toEqual([]);
    expect(await fs.readFile(r.asset.files.source, 'utf8')).toBe('W = 1');
    const again = new Assets(path.join(dir, 'data'), path.join(dir, 'models'));
    await again.init();
    expect(again.get('schrank-eiche').materials).toEqual(['Eiche']);
  });

  it('nennt falsche Maße, Einheiten, Drehung und Lage verständlich', async () => {
    expect((await failure(add({}, cabinet(1.2)))).message).toContain('120 cm');
    expect((await failure(add({}, cabinet(100, 60, 200)))).message).toContain('Falsche Einheit');
    expect((await failure(add({}, cabinet(0.6, 1, 2)))).message).toContain('um 90° gedreht');
    const e = await failure(add({}, glb([{ min: [0, 0, 0.1], max: [1, 0.6, 2.1] }])));
    expect(e.code).toBe('asset_invalid');
    for (const part of ['3 Mängel', 'Unterkante', 'Rückseite', 'Mitte']) expect(e.message).toContain(part);
    expect(assets.latest()).toEqual([]);
  });

  it('rechnet Verschiebung, Drehung und Skalierung der Objekte ein', async () => {
    const half = glb([{ min: [-0.3, -0.5, 0], max: [0.3, 0.5, 1] }], (j) => { Object.assign(j.nodes[0], { translation: [0, 0, 0.3], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], scale: [1, 2, 1] }); });
    expect((await add({}, half)).asset.size).toEqual(SIZE);
  });

  it('lehnt unbrauchbare Dateien ab', async () => {
    expect((await failure(add({}, Buffer.from('kein Modell, nur Text')))).message).toContain('keine GLB-Datei');
    expect((await failure(add({}, cabinet().subarray(0, 300)))).code).toBe('asset_invalid');
    const box = [{ min: [-0.5, -0.6, 0], max: [0.5, 0, 2] }];
    expect((await failure(add({}, glb(box, (j) => { j.extensionsRequired = ['KHR_draco_mesh_compression']; })))).message).toContain('draco');
    expect((await failure(add({}, glb(box, (j) => { j.images = [{ uri: 'https://example.com/x.png' }]; })))).message).toContain('andere Dateien');
    expect((await failure(add({}, glb(box, (j) => { delete j.meshes[0].primitives[0].material; })))).message).toContain('Ohne Material: "Teil 1"');
    expect((await failure(tool('import_asset', { file: 'm.glb', name: 'X', description: 'x', size: SIZE, source: 'x' }))).code).toBe('file_not_found');
    expect((await failure(add({ sourceFile: await file('geheim.txt', 'x') }))).code).toBe('wrong_file_type');
  });

  it('hält präparierten Dateien stand', async () => {
    const box = [{ min: [-0.5, -0.6, 0], max: [0.5, 0, 2] }], message = async (change: (j: any) => void) => (await failure(add({}, glb(box, change)))).message;
    // Endlosschleife über einen Zähler ohne Daten dahinter
    expect(await message((j) => { j.bufferViews[0].byteStride = 0; j.accessors[0].count = 1e15; })).toContain('beschädigt');
    expect(await message((j) => { j.accessors[0].count = 1e9; })).toContain('beschädigt');
    // 2^40 Besuche ohne die Regel "ein Knoten, ein Elternteil"
    expect(await message((j) => { j.nodes = Array.from({ length: 41 }, (_, i) => (i < 40 ? { children: [i + 1, i + 1] } : { mesh: 0 })); })).toContain('Objekthierarchie');
    // Als Liste verkleidete Verweise umgehen die Merkliste besuchter Knoten nicht
    expect(await message((j) => { j.nodes = Array.from({ length: 41 }, (_, i) => (i < 40 ? { children: [[i + 1], [i + 1]] } : { mesh: 0 })); })).toContain('nodes');
    // Ein kleines Netz, tausendfach gezeichnet, zählt tausendfach
    expect(await message((j) => { j.meshes[0].primitives = Array(5000).fill({ ...j.meshes[0].primitives[0], mode: 1 }); j.nodes = Array(3).fill({ mesh: 0 }); j.scenes[0].nodes = [0, 1, 2]; })).toContain('Einzelteilen');
    // Auch Unbenutztes und Nebenattribute müssen stimmen
    expect(await message((j) => { j.accessors.push({ bufferView: 0, componentType: 5126, count: 1e9, type: 'VEC3' }); })).toContain('accessors');
    expect(await message((j) => { j.accessors.push({ ...j.accessors[0], count: 3 }); j.meshes[0].primitives[0].attributes.NORMAL = 1; })).toContain('attributes');
    expect(await message((j) => { j.scenes.push({ nodes: [0] }); })).toContain('mehrere Szenen');
    expect(await message((j) => { j.nodes[0].extensions = { EXT_mesh_gpu_instancing: {} }; })).toContain('nodes');
    expect(await message((j) => { j.extensionsUsed = ['EXT_mesh_gpu_instancing']; })).toContain('Nicht unterstützte');
    expect(await message((j) => { j.meshes = 'kaputt'; })).toContain('meshes');
    for (const mode of [5, 6]) expect(await message((j) => { j.meshes[0].primitives.push({ ...j.meshes[0].primitives[0], mode }); })).toContain('Dreiecksstreifen');
    // Zweiter JSON-Abschnitt und angehängte Daten
    const good = cabinet(), chunk = good.subarray(12, 20 + good.readUInt32LE(12)), twice = Buffer.concat([good, chunk]);
    expect((await failure(add({}, twice))).message).toContain('überzählige Daten');
    twice.writeUInt32LE(twice.length, 8);
    expect((await failure(add({}, twice))).message).toContain('unerwarteten Aufbau');
    expect(assets.latest()).toEqual([]);
  });

  it('legt Überarbeitungen als neue Version an und lässt Aufgestelltes unverändert', async () => {
    await add();
    await tool('place_asset', { asset: 'schrank-eiche', wall: 'a.w2', align: 'left' });
    expect((await failure(add())).code).toBe('id_taken');
    const wide = { size: { ...SIZE, depth: 0.5 }, newVersion: true };
    expect((await add(wide, cabinet(1, 0.5))).asset.version).toBe(2);
    expect(store.project.rooms[0].furniture[0]).toMatchObject({ version: 1, size: [1, 0.6, 2] });
    const before = wallBehind(store.project.rooms[0], store.project.rooms[0].furniture[0])!;
    await run(['update_furniture', { furniture: 'a.schrank-eiche', version: 2 }]);
    const f = store.project.rooms[0].furniture[0];
    expect(f).toMatchObject({ version: 2, size: [1, 0.5, 2] });
    expect(wallBehind(store.project.rooms[0], f)).toEqual(before);
  });

  it('löscht nur unbenutzte Modelle und vergibt Versionsnummern nie neu', async () => {
    await add();
    await tool('place_asset', { asset: 'schrank-eiche', wall: 'a.w2' });
    await store.create('Anderes');
    expect((await failure(tool('delete_asset', { asset: 'schrank-eiche' }))).message).toContain('Meine Wohnung');
    await store.open('meine-wohnung');
    await run(['delete_furniture', { furniture: 'a.schrank-eiche' }]);
    await tool('delete_asset', { asset: 'schrank-eiche' });
    expect(assets.latest()).toEqual([]);
    expect((await add()).asset.version).toBe(2);
  });
});

describe('Aufstellen', () => {
  const item = (i = 0) => store.project.rooms[0].furniture[i];
  beforeEach(() => add());

  it('stellt an jede Wand mit der Rückseite, vor die Sockelleiste', async () => {
    for (const wall of ['a.w1', 'a.w2', 'a.w3', 'a.w4']) {
      const r = await run(['place_asset', { asset: 'schrank-eiche', wall, offsetRight: 0.3 }]), f = store.project.rooms[0].furniture.at(-1)!;
      const L = wall === 'a.w1' || wall === 'a.w3' ? 3 : 4, b = wallBehind(store.project.rooms[0], f)!;
      expect(store.project.rooms[0].walls[b.index].id).toBe(wall);
      expect(b.offset).toBeCloseTo(L - 1.3);
      expect(b.distance).toBeCloseTo(0.014);
      expect(r.changed).toEqual(['a', f.id]);
      await run(['delete_furniture', { furniture: f.id }]);
    }
  });

  it('dreht die Vorderseite an der Nordwand nach Süden', async () => {
    await run(['place_asset', { asset: 'schrank-eiche', id: 'schrank', wall: 'a.w2', align: 'left', distance: 0 }]);
    expect(item()).toMatchObject({ id: 'a.schrank', rotation: 0, position: [0.5, 2.7] });
  });

  it('warnt vor Tür, Wand, Dachschräge und anderen Möbeln', async () => {
    const warn = async (args: object) => { const { warnings } = await run(['place_asset', { asset: 'schrank-eiche', id: 'x', ...args }]); await store.undo(); return warnings.join(' '); };
    expect(await warn({ wall: 'a.w2', align: 'left' })).toBe('');
    expect(await warn({ wall: 'a.w4', offset: 0.5 })).toContain('versperrt "a.tuer"');
    // Türblatt öffnet nach innen bis 0,885 m in den Raum.
    expect(await warn({ room: 'a', at: [3.2, 0.8] })).toContain('Schwenkbereich von "a.tuer"');
    expect(await warn({ room: 'a', at: [0.2, 1.5] })).toContain('ragt in eine Wand');
    expect(await warn({ wall: 'a.w2', align: 'left', elevation: 0.8 })).toContain('nur 2.5 m hoch');
    await run(['update_room', { room: 'a', slopes: [{ wall: 'w2', kneeHeight: 1, angle: 45 }] }]);
    expect(await warn({ wall: 'a.w2', align: 'left' })).toContain('nur 1.0');
    await run(['update_room', { room: 'a', slopes: [] }], ['place_asset', { asset: 'schrank-eiche', id: 'y', wall: 'a.w2', align: 'left' }]);
    expect(await warn({ wall: 'a.w2', offset: 0.9 })).toContain('überschneiden sich');
    expect(await warn({ wall: 'a.w2', offset: 1 })).toBe('');
  });

  it('geht mit, wenn Wand oder Raum sich bewegen', async () => {
    await run(['place_asset', { asset: 'schrank-eiche', wall: 'a.w2', offset: 1 }]);
    await run(['update_wall', { wall: 'a.w2', move: 0.5 }]);
    expect(wallBehind(store.project.rooms[0], item())).toMatchObject({ index: 1, offset: 1 });
    await run(['update_room', { room: 'a', rotate: 90, moveBy: [3, 1] }]);
    const b = wallBehind(store.project.rooms[0], item())!;
    expect(b.index).toBe(1);
    expect(b.offset).toBeCloseTo(1);
    expect(b.distance).toBeCloseTo(0.014);
  });

  it('meldet widersprüchliche und fehlende Lageangaben', async () => {
    const code = async (args: object) => (await failure(run(['place_asset', { asset: 'schrank-eiche', ...args }]))).code;
    expect(await code({})).toBe('position_required');
    expect(await code({ wall: 'a.w2', at: [1, 1] })).toBe('ambiguous_position');
    expect(await code({ wall: 'a.w2', offset: 0, align: 'left' })).toBe('ambiguous_position');
    await run(['place_asset', { asset: 'schrank-eiche', room: 'a', at: [2, 1.5] }]);
    expect((await failure(run(['update_furniture', { furniture: 'a.schrank-eiche', offset: 1 }]))).code).toBe('wall_required');
  });

  it('erscheint in Beschreibung, Grundriss und hält die Kamera frei', async () => {
    await run(['place_asset', { asset: 'schrank-eiche', wall: 'a.w2', align: 'left' }]);
    expect(describeProject(store.project).rooms[0].furniture[0]).toMatchObject({ atWall: { wall: 'a.w2', offset: 0 } });
    expect(floorplanSvg(store.project)).toContain('>schrank-eiche</text>');
    for (const corner of [0, 1, 2, 3]) {
      const { position: [x, y, z] } = resolveView(store.project, { view: 'room', corner });
      expect(furnitureAt(store.project.rooms[0], [x, y], z)).toBe(false);
    }
  });

  it('öffnet ältere Projekte ohne Möbelliste', async () => {
    const old = structuredClone(store.project) as any;
    for (const r of old.rooms) delete r.furniture;
    await fs.writeFile(path.join(dir, 'data', 'alt.json'), JSON.stringify({ ...old, id: 'alt' }));
    await store.open('alt');
    expect(store.project.rooms[0].furniture).toEqual([]);
  });
});

describe('Aufstellen an Markierungen', () => {
  const room = () => store.project.rooms[0], item = () => room().furniture.at(-1)!;
  beforeEach(() => add());

  it('stellt an die Markierung und entfernt sie danach', async () => {
    await run(['add_marker', { room: 'a', at: [2, 1.4], note: 'Schrank' }]);
    const r = await tool('place_asset', { asset: 'schrank-eiche', marker: 'a.marker1' });
    expect(item()).toMatchObject({ position: [2, 1.4], elevation: 0, rotation: 0 });
    expect(r.changed).toEqual(['a', 'a.schrank-eiche']);
    expect(r.notes.join()).toContain('a.marker1');
    expect(room().markers).toEqual([]);
    await store.undo();
    expect([room().markers.length, room().furniture.length]).toEqual([1, 0]);
  });

  it('rückt dicht vor einer Wand mit der Rückseite heran und bleibt in der Ecke im Raum', async () => {
    await run(['add_marker', { room: 'a', at: [3.8, 2.75] }], ['place_asset', { asset: 'schrank-eiche', marker: 'a.marker1', keepMarker: true }]);
    const b = wallBehind(room(), item())!;
    expect(room().walls[b.index].id).toBe('a.w3');
    expect(b.offset).toBeCloseTo(0);
    expect(b.distance).toBeCloseTo(0.014);
    expect(room().markers).toHaveLength(1);
  });

  it('hängt an Wand und Decke auf der markierten Höhe', async () => {
    await add({ name: 'Bild', size: { width: 0.6, depth: 0.03, height: 0.4 } }, cabinet(0.6, 0.03, 0.4));
    await run(['add_marker', { wall: 'a.w2', offset: 1, height: 1.5 }], ['place_asset', { asset: 'bild', marker: 'a.marker1' }]);
    expect(item().elevation).toBeCloseTo(1.3);
    expect(wallBehind(room(), item())).toMatchObject({ index: 1, offset: 0.7, distance: 0 });
    await run(['add_marker', { room: 'a', at: [2, 1], height: 2.5 }], ['place_asset', { asset: 'bild', marker: 'a.marker1' }]);
    expect(item()).toMatchObject({ position: [2, 1], elevation: 2.1 });
    // Ein hoher Schrank an einer Wandmarkierung steht auf dem Boden, nicht darunter.
    await run(['add_marker', { wall: 'a.w3', offset: 1.5, height: 0.8 }], ['place_asset', { asset: 'schrank-eiche', marker: 'a.marker1' }]);
    expect(item().elevation).toBe(0);
  });

  it('stellt auf ein Möbel und versetzt Vorhandenes', async () => {
    await add({ name: 'Tisch', size: { width: 1.2, depth: 0.8, height: 0.75 } }, cabinet(1.2, 0.8, 0.75));
    await add({ name: 'Lampe', size: { width: 0.2, depth: 0.2, height: 0.4 } }, cabinet(0.2, 0.2, 0.4));
    await run(['place_asset', { asset: 'tisch', room: 'a', at: [2, 1.5] }], ['add_marker', { room: 'a', at: [2.3, 1.5], height: 0.75 }]);
    expect(describeProject(store.project).rooms[0].markers[0]).toMatchObject({ on: 'furniture', furniture: 'a.tisch' });
    const { warnings } = await run(['place_asset', { asset: 'lampe', marker: 'a.marker1' }]);
    expect(item()).toMatchObject({ position: [2.3, 1.5], elevation: 0.75 });
    expect(warnings).toEqual([]);
    await run(['add_marker', { room: 'a', at: [3, 2] }], ['update_furniture', { furniture: 'a.lampe', marker: 'a.marker1', rotation: 90 }]);
    expect(item()).toMatchObject({ position: [3, 2], elevation: 0, rotation: 90 });
    expect(room().markers).toEqual([]);
  });

  it('meldet Widersprüche und unbekannte Markierungen', async () => {
    await run(['add_marker', { room: 'a', at: [2, 1.5] }], ['create_room', { name: 'B', id: 'b', size: { width: 3, depth: 3 }, at: [9, 0] }]);
    const code = async (command: string, args: object) => (await failure(run([command, args]))).code;
    expect(await code('place_asset', { asset: 'schrank-eiche', marker: 'a.marker9' })).toBe('marker_not_found');
    expect(await code('place_asset', { asset: 'schrank-eiche', marker: 'a.marker1', at: [1, 1] })).toBe('ambiguous_position');
    expect(await code('place_asset', { asset: 'schrank-eiche', marker: 'a.marker1', room: 'b' })).toBe('marker_wrong_room');
    await run(['place_asset', { asset: 'schrank-eiche', room: 'b', at: [10.5, 1.5] }]);
    expect(await code('update_furniture', { furniture: 'b.schrank-eiche', marker: 'a.marker1' })).toBe('marker_wrong_room');
    expect(room().markers).toHaveLength(1);
  });

  it('öffnet ältere Projekte ohne Markierungen', async () => {
    const old = structuredClone(store.project) as any;
    for (const r of old.rooms) delete r.markers;
    await fs.writeFile(path.join(dir, 'data', 'alt.json'), JSON.stringify({ ...old, id: 'alt' }));
    await store.open('alt');
    expect(room().markers).toEqual([]);
    await run(['add_marker', { room: 'a', at: [1, 1] }]);
    expect(markerPlace(room(), room().markers[0]).on).toBe('floor');
  });
});

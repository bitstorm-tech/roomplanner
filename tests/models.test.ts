import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Assets } from '../server/assets.ts';
import { Clients } from '../server/clients.ts';
import { Photos } from '../server/photos.ts';
import { Store } from '../server/store.ts';
import { createTools } from '../server/tools.ts';
import { parseArgs } from '../shared/commands.ts';
import { floorplanSvg, path as svgPath, planGeometry } from '../shared/floorplan.ts';
import { furnitureAt, furnitureWarnings, wallBehind } from '../shared/furniture.ts';
import { cross, pointInPolygon, round, sub } from '../shared/geometry.ts';
import { spotInPlan } from '../shared/markers.ts';
import { footprintProblem } from '../shared/models.ts';
import type { Kit } from '../src/render/defineModel.ts';
import { buildModel, modelProblems } from '../src/render/kit.ts';
import example from '../src/example/kleiderschrank.ts';

const SRC = path.resolve(import.meta.dir, '../src'), LIB = JSON.stringify(path.join(SRC, 'render/defineModel.ts'));

describe('Modelle im Repository', () => {
  it('sind maßhaltig, das Beispiel eingeschlossen', async () => {
    const files = (await fs.readdir(path.join(SRC, 'models'))).filter((f) => f.endsWith('.ts'));
    const models = await Promise.all(files.map(async (f) => [f, (await import(path.join(SRC, 'models', f))).default]));
    for (const [f, m] of [['Beispiel', example], ...models]) expect({ f, problems: modelProblems(m as any) }).toEqual({ f, problems: [] });
  });

  it('legen Holz in echter Größe und in Faserrichtung auf', () => {
    const m = { ...example, params: {}, size: () => [1, 0.02, 2] as [number, number, number], build: (kit: any) => kit.box(kit.wood('oak'), [-0.5, 0, 0], [0.5, 2, 0.02], { bevel: 0 }) };
    const { position: p, uv } = buildModel(m as any, {}).meshes[0].geometry.attributes, front = [...Array(p.count).keys()].filter((i) => p.getZ(i) > 0.0199);
    const pairs = front.flatMap((i) => front.map((k) => [Math.abs(p.getY(i) - p.getY(k)), Math.abs(uv.getX(i) - uv.getX(k))]));
    expect(Math.max(...pairs.map((q) => q[1]))).toBeCloseTo(2, 4);
  });
});

describe('Baukasten', () => {
  const bounds = (build: (kit: Kit) => void) => { const { min, max } = buildModel({ ...example, params: {}, build } as any, {}).bounds; return [...min, ...max].map((v) => Math.round(v * 1e4) / 1e4 + 0); };
  it('hält bei jedem Bauteil die angegebenen Maße ein, auch gedreht und verschoben', () => {
    expect(bounds((k) => k.box(k.paint('#ffffff'), [1, 1, 1], [0, 0, 0]))).toEqual([0, 0, 0, 1, 1, 1]);
    expect(bounds((k) => k.frame(k.wood('oak'), [-0.5, 0, 0.02], [0.5, 2, 0], 0.08))).toEqual([-0.5, 0, 0, 0.5, 2, 0.02]);
    expect(bounds((k) => k.extrude(k.wood('oak'), [[0, 0], [1, 0], [1, 1], [0, 1]], 0, 0.1, { bevel: 0.01, holes: [[[0.4, 0.4], [0.6, 0.4], [0.6, 0.6]]] }))).toEqual([0, 0, 0, 1, 1, 0.1]);
    expect(bounds((k) => k.lathe(k.metal('brass'), [[0, 0], [0.1, 0], [0.1, 0.5], [0, 0.5]], [1, 0, 0]))).toEqual([0.9, 0, -0.1, 1.1, 0.5, 0.1]);
    expect(bounds((k) => k.group({ at: [0, 1, 0], turn: [0, 90, 0] }, () => k.group({ at: [0, 0, 1] }, () => k.box(k.metal('black'), [0, 0, 0], [0.2, 0.3, 0.4]))))).toEqual([1, 1, -0.2, 1.4, 1.3, 0]);
  });

  it('macht aus Weiß kein überstrahlendes Weiß', () => {
    const [m] = buildModel({ ...example, params: {}, build: (k: Kit) => k.box(k.material({ color: '#ffffff' }), [0, 0, 0], [1, 1, 1]) } as any, {}).meshes;
    expect(m.material.color.r).toBeCloseTo(0.82);
  });
});

let dir: string, assets: Assets, store: Store, tool: (name: string, args?: object) => Promise<any>;
const failure = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as { code: string; message: string; hint: string }; } throw new Error('Fehler erwartet'); };
/** Regal aus zwei Quadern. deep: Tiefe, wie sie wirklich gebaut wird. */
const shelf = (o: { name?: string; deep?: number; extra?: string; params?: string; before?: string } = {}) => `import { defineModel } from ${LIB};
${o.before ?? ''}
export default defineModel({
  name: '${o.name ?? 'Regal'}', description: 'Offenes Regal, Buche', source: 'Test',
  params: { width: { label: 'Breite', default: 0.8, min: 0.4, max: 1.6 }, color: { label: 'Farbe', default: '#ffffff', color: true }${o.params ?? ''} },
  size: (p) => [p.width, 0.3, 1.8],
  build({ box, wood, paint }, p) { ${o.extra ?? ''} box(wood('beech'), [-p.width / 2, 0, 0], [p.width / 2, 0.9, ${o.deep ?? 0.3}]); box(paint(p.color), [-p.width / 2, 0.9, 0], [p.width / 2, 1.8, 0.1]); },
});
`;
const put = (name: string, text: string) => fs.writeFile(path.join(dir, 'models', name), text);
const placed = () => store.project.rooms[0].furniture[0];

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'raumplaner-'));
  await fs.mkdir(path.join(dir, 'models'));
  assets = new Assets(path.join(dir, 'data'), path.join(dir, 'models'));
  await assets.init();
  store = new Store(path.join(dir, 'data'), undefined, assets);
  await store.init();
  const tools = createTools(store, new Clients(''), assets, new Photos(path.join(dir, 'data')));
  tool = async (name, args = {}) => { const t = tools.find((x) => x.name === name)!; return (await t.run(parseArgs(t.input, args, name))).data; };
  await tool('create_room', { name: 'A', id: 'a', size: { width: 4, depth: 3 } });
});
afterEach(() => fs.rm(dir, { recursive: true }));

describe('Katalog', () => {
  it('nimmt eine neue Datei ohne Import auf und findet sie auch nach einstellbaren Maßen', async () => {
    await put('regal.ts', shelf());
    const { assets: found } = await tool('list_assets', { query: 'regal', size: { width: 1.2 } });
    expect(found[0]).toMatchObject({ id: 'regal', size: { width: 0.8, depth: 0.3, height: 1.8 }, params: { width: { min: 0.4 } }, files: { model: path.join(dir, 'models/regal.ts') } });
    expect((await tool('list_assets', { query: 'regal', size: { width: 2 } })).assets).toEqual([]);
    expect((await tool('list_assets', { query: 'regal', size: { depth: 0.5 } })).assets).toEqual([]);
  });

  it('nennt Mängel verständlich und behält beim Bearbeiten den letzten guten Stand', async () => {
    const problems = async (text: string) => { await put('regal.ts', text); return (await tool('list_assets')).broken?.[0].problems.join(' '); };
    expect(await problems(shelf({ deep: 0.4 }))).toContain('80 cm × 40 cm × 180 cm, size sagt 80 cm × 30 cm × 180 cm');
    expect((await failure(tool('place_asset', { asset: 'regal', wall: 'a.w2' }))).code).toBe('asset_broken');
    expect(await problems(shelf())).toBeUndefined();
    await tool('place_asset', { asset: 'regal', wall: 'a.w2' });
    const { version } = placed();
    expect(await problems(`${shelf()}\nconst x = (`)).toContain('regal.ts, Zeile');
    expect(await problems(shelf({ extra: "if (p.width > 1) throw new Error('zu breit');" }))).toContain('bei width = 1.6): zu breit');
    expect(await problems(shelf({ params: ", n: { label: 'N', default: 9, min: 0, max: 3 }" }))).toContain('params.n');
    expect(await problems('export default 1;')).toContain('defineModel');
    expect([placed().version, !!assets.models.bundle(version as string)]).toEqual([version, true]);
  });

  it('meldet unbrauchbare Dateinamen und schon vergebene IDs', async () => {
    await put('Mein Regal.ts', shelf());
    expect((await tool('list_assets')).broken[0]).toMatchObject({ id: 'Mein Regal.ts' });
  });

  it('übersteht Endlosschleifen, ohne andere Modelle zu verlieren', async () => {
    assets.models.patience = 2000;
    await Promise.all([put('a-schleife.ts', shelf({ before: 'while (true) {}' })), put('regal.ts', shelf())]);
    const r = await tool('list_assets');
    expect([r.assets.map((m: any) => m.id), r.broken[0].id]).toEqual([['regal'], 'a-schleife']);
    expect(r.broken[0].problems[0]).toContain('Endlosschleife');
  }, 10_000);

  it('erklärt in der Anleitung den Weg mit Baukasten und Beispiel', async () => {
    const { guide } = await tool('get_asset_guide');
    for (const part of [path.join(dir, 'models'), 'export interface Kit', "name: 'Kleiderschrank Eiche'"]) expect(guide).toContain(part);
    expect((await tool('get_asset_guide', { kind: 'blender' })).guide).toContain('import bpy');
  });
});

describe('Aufstellen', () => {
  beforeEach(() => put('regal.ts', shelf()));

  it('merkt sich nur abweichende Werte und prüft neue', async () => {
    await tool('place_asset', { asset: 'regal', wall: 'a.w2', align: 'left', params: { width: 1.2 } });
    expect(placed()).toMatchObject({ params: { width: 1.2 }, size: [1.2, 0.3, 1.8] });
    await tool('update_furniture', { furniture: 'a.regal', params: { color: '#ff0000' } });
    expect(placed().params).toEqual({ width: 1.2, color: '#ff0000' });
    await tool('update_furniture', { furniture: 'a.regal', params: { width: null } });
    expect([placed().params, placed().size[0]]).toEqual([{ color: '#ff0000' }, 0.8]);
    for (const params of [{ width: 5 }, { width: '1' }, { color: 'rot' }, { hoehe: 2 }]) expect((await failure(tool('update_furniture', { furniture: 'a.regal', params }))).code).toBe('invalid_params');
    expect((await failure(tool('update_furniture', { furniture: 'a.regal', version: 1 }))).code).toBe('no_versions');
    expect((await failure(tool('delete_asset', { asset: 'regal' }))).code).toBe('asset_is_code');
  });

  it('zieht aufgestellte Möbel nach, wenn sich die Datei ändert, auch nach Rückgängig', async () => {
    await tool('place_asset', { asset: 'regal', wall: 'a.w2', params: { width: 1.2 } });
    await tool('update_furniture', { furniture: 'a.regal', offset: 1 });
    const old = placed();
    await put('regal.ts', shelf({ name: 'Regal tief' }).replaceAll('0.3', '0.5'));
    await tool('list_assets');
    expect(placed()).toMatchObject({ name: 'Regal tief', size: [1.2, 0.5, 1.8], params: { width: 1.2 } });
    expect(placed().version).not.toBe(old.version);
    // Die Rückseite bleibt an der Wand.
    expect(wallBehind(store.project.rooms[0], placed())).toEqual({ index: 1, offset: 1, distance: 0.014 });
    await tool('undo');
    expect([placed().size[1], placed().name]).toEqual([0.5, 'Regal tief']);
    // Auch ein zwischendurch geschlossenes Projekt bekommt beim Öffnen den neuen Stand.
    const id = store.project.id;
    await tool('create_project', { name: 'B' });
    await put('regal.ts', shelf({ name: 'Regal neu' }));
    await tool('open_project', { id });
    expect([placed().size[1], placed().name]).toEqual([0.3, 'Regal neu']);
  });

  it('lässt Möbel stehen, wenn die Datei verschwindet', async () => {
    await tool('place_asset', { asset: 'regal', wall: 'a.w2' });
    await fs.rm(path.join(dir, 'models/regal.ts'));
    expect((await tool('list_assets')).assets).toEqual([]);
    expect(placed().name).toBe('Regal');
    expect((await failure(tool('place_asset', { asset: 'regal', wall: 'a.w3' }))).hint).toContain('get_asset_guide');
  });
});

describe('Möbelumrisse', () => {
  const cabinet = `export { default } from ${JSON.stringify(path.join(SRC, 'models/rauch-eckschrank-sonoma.ts'))};`;

  it('zeichnet den gedrehten Eckschrank mit schräger Front im Plan und im SVG', async () => {
    await put('ecke.ts', cabinet);
    const shape = (await tool('list_assets')).assets[0].footprint;
    expect(shape.points).toHaveLength(5);
    await tool('place_asset', { asset: 'ecke', room: 'a', at: [2, 1.5], rotation: 90 });
    expect((await tool('get_scene')).rooms[0].furniture[0].footprint).toEqual(shape);
    const { outline, front, label } = planGeometry(store.project).furniture[0];
    expect(outline.map((p) => p.map((v) => round(v)))).toEqual([[1.544, 1.043], [1.544, 1.957], [2.456, 1.957], [2.456, 1.435], [2.066, 1.043]]);
    expect(cross(sub(front[1], front[0]), sub(outline[4], outline[3]))).toBeCloseTo(0, 8);
    expect([...front, label.at].every((p) => pointInPolygon(p, outline))).toBe(true);
    const svg = floorplanSvg(store.project);
    expect(svg).toContain(svgPath(outline));
    expect(svg).toContain(svgPath(front, false));
  });

  it('hält die ausgesparte Ecke bei Markierungen und Kollisionen frei', async () => {
    await put('ecke.ts', cabinet);
    await tool('place_asset', { asset: 'ecke', room: 'a', at: [2, 1.5], rotation: 90 });
    const project = store.project, room = project.rooms[0];
    expect(spotInPlan(project, [2.38, 1.12], 0.01)?.height).toBe(0);
    expect(spotInPlan(project, [2, 1.5], 0.01)?.height).toBe(2.12);
    expect(furnitureAt(room, [2.38, 1.12], 1, 0.02)).toBe(false);
    expect(furnitureAt(room, [2.38, 1.12], 1, 0.2)).toBe(true);
    const testRoom = structuredClone(room);
    testRoom.furniture.push({ ...placed(), id: 'a.probe', footprint: undefined, size: [0.1, 0.1, 0.1], position: [2.38, 1.12] });
    expect(furnitureWarnings(project, testRoom)).toEqual([]);
    testRoom.furniture[1].position = [2.26, 1.24];
    expect(furnitureWarnings(project, testRoom).join()).toContain('überschneiden');
  });

  it('aktualisiert die Kontur bei neuen Maßen und beim Wechsel zurück zum Rechteck', async () => {
    const withShape = shelf().replace('  build(', '  footprint: ({ width: w }) => ({ points: [[-w/2,0],[w/2,0],[w/2,0.3],[0,0.3],[-w/2,0.2]], frontEdge: 3 }), build(');
    await put('regal.ts', shelf());
    await tool('place_asset', { asset: 'regal', wall: 'a.w2' });
    const position = placed().position;
    await put('regal.ts', withShape);
    await tool('list_assets');
    expect(placed().position).toEqual(position);
    expect(placed().footprint?.points[0]).toEqual([-0.4, 0]);
    await tool('update_furniture', { furniture: 'a.regal', params: { width: 1.2 } });
    expect(placed().footprint?.points[0]).toEqual([-0.6, 0]);
    await put('regal.ts', shelf());
    await tool('list_assets');
    expect(placed().footprint).toBeUndefined();
    expect(planGeometry(store.project).furniture[0].outline).toHaveLength(4);
  });

  it('meldet ungültige Frontkanten, konkave und zu große Umrisse', async () => {
    await put('regal.ts', shelf().replace('  build(', '  footprint: () => ({ points: [[0,0],[0.2,0],[0,0.2]], frontEdge: 3 }), build('));
    expect((await tool('list_assets')).broken[0].problems.join()).toContain('frontEdge');
    expect(footprintProblem({ points: [[0, 0], [1, 0], [0.3, 0.3], [0, 1]], frontEdge: 0 }, [2, 1, 1])).toContain('konvex');
    expect(footprintProblem({ points: [[0, 0], [1, 0], [0, 1]], frontEdge: 0 }, [1, 1, 1])).toContain('size');
  });
});

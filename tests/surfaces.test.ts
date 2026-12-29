import { describe, expect, it } from 'bun:test';
import { execute, type CommandCall, type CommandError } from '../shared/commands.ts';
import { capTop, wallTop } from '../shared/geometry.ts';
import { MATERIALS } from '../shared/materials.ts';
import { emptyProject, type Project } from '../shared/model.ts';
import { tilesOf } from '../shared/tiles.ts';
import { tileMaps, tileSpan } from '../src/render/tileTexture.ts';

const run = (calls: CommandCall[], p: Project = emptyProject('t', 'Test')) => execute(p, calls).project;
const c = (command: string, args: object): CommandCall => ({ command, args });
const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as CommandError).code; } return null; };
const lower = { height: 1.2, material: 'tile-plain', tiles: { width: 0.15 } };
const base = run([c('create_room', { name: 'Bad', id: 'bad', size: { width: 3, depth: 2 }, wallFinish: { material: 'paint', lower } })]);

describe('Geteilte Wände', () => {
  it('gelten für den Raum oder eine einzelne Wand und lassen sich wieder aufheben', () => {
    expect(base.rooms[0].wallFinish.lower).toEqual(lower);
    const own = run([c('update_wall', { wall: 'bad.w1', finish: { material: 'plaster', lower: { ...lower, height: 2 } } })], base);
    expect(own.rooms[0].walls[0].finish?.lower?.height).toBe(2);
    expect(run([c('update_room', { room: 'bad', wallFinish: { material: 'paint' } })], own).rooms[0].wallFinish.lower).toBeUndefined();
    expect(run([c('update_wall', { wall: 'bad.w1', finish: null })], own).rooms[0].walls[0].finish).toBeUndefined();
  });

  it('gehen beim Einbau eines Vorsprungs auf die neuen Wände über, ohne Verbindung zur alten', () => {
    const p = run([c('update_wall', { wall: 'bad.w2', finish: { material: 'paint', lower } }), c('add_projection', { wall: 'bad.w2', offset: 1, width: 0.5, depth: 0.2 })], base);
    const split = p.rooms[0].walls.filter((w) => w.finish?.lower);
    expect(split).toHaveLength(5);
    expect(new Set(split.map((w) => w.finish!.lower)).size).toBe(5);
  });

  it('lehnen unpassende Angaben ab', () => {
    const set = (finish: object) => code(() => run([c('update_wall', { wall: 'bad.w1', finish })], base));
    expect(set({ material: 'paint', lower: { height: 1, material: 'carpet' } })).toBe('material_wrong_surface');
    expect(set({ material: 'paint', lower: { height: 1, material: 'fehlt' } })).toBe('material_not_found');
    expect(set({ material: 'paint', lower: { material: 'tile-plain' } })).toBe('invalid_arguments');
    expect(set({ material: 'paint', tiles: { width: 0.1 } })).toBe('tiles_not_supported');
    expect(set({ material: 'tile-plain', tiles: { width: 15 } })).toBe('invalid_arguments');
    expect(code(() => run([c('update_room', { room: 'bad', floor: { material: 'terrazzo', lower } })], base))).toBe('invalid_arguments');
  });

  it('enden unter einer Dachschräge an der Decke', () => {
    expect(capTop([[0, 1], [2, 3], [5, 3]], 2)).toEqual([[0, 1], [1, 2], [2, 2], [5, 2]]);
    expect(capTop([[0, 2.5], [4, 2.5]], 1.2)).toEqual([[0, 1.2], [4, 1.2]]);
    expect(capTop([[0, 1], [4, 1]], 1.2)).toEqual([[0, 1], [4, 1]]);
    // Vor dem Kniestock ist die Schräge schon höher, sonst bliebe über dem Belag ein Spalt.
    const attic = run([c('update_room', { room: 'bad', slopes: [{ wall: 'w1', kneeHeight: 0.9, angle: 45 }] })], base).rooms[0];
    expect(wallTop(attic, 0)[0][1]).toBeCloseTo(0.9);
    expect(wallTop(attic, 0, 0.009)[0][1]).toBeCloseTo(0.909);
  });
});

it('Abschlussleiste gehört nur zum unteren Teil', () => {
  const trim = { height: 0.025, color: '#f1ead9' };
  expect(run([c('update_room', { room: 'bad', wallFinish: { material: 'paint', lower: { ...lower, trim } } })], base).rooms[0].wallFinish.lower?.trim).toEqual(trim);
  expect(code(() => run([c('update_room', { room: 'bad', wallFinish: { material: 'paint', trim } })], base))).toBe('invalid_arguments');
});

describe('Fliesen', () => {
  const plain = tilesOf({ material: 'tile-plain' })!;
  it('ergänzen eigene Werte um die Vorgaben des Materials', () => {
    expect(tilesOf({ material: 'tile-metro', tiles: { width: 0.3 } })).toMatchObject({ width: 0.3, height: 0.1, bond: 'half' });
    expect(tilesOf({ material: 'paint' })).toBeNull();
  });

  it('wiederholen sich nach ganzen Fliesen, auch bei extremen Formaten', () => {
    for (const t of [{}, { width: 3, height: 0.01 }, { width: 0.01, height: 3, joint: 0 }, { width: 1.2, height: 0.2, bond: 'third' as const }, { width: 0.01, height: 0.01, joint: 0.03 }]) {
      const tiles = { ...plain, ...t }, s = tileSpan(tiles);
      expect(s.span[0]).toBeCloseTo(s.cols * (tiles.width + tiles.joint));
      expect(s.rows % s.period).toBe(0);
      expect(Math.max(...s.size)).toBeLessThanOrEqual(1536);
      const m = tileMaps({ tiles, look: 'plain', color: '#ffffff' });
      expect(m.color).toHaveLength(s.size[0] * s.size[1] * 4);
    }
  });

  it('zeigen bei großen gemaserten Formaten mehrere verschiedene Fliesen', () => {
    const s = tileSpan({ ...plain, width: 0.6, height: 1.2 }, 'marble');
    expect(s.cols * s.rows).toBeGreaterThanOrEqual(8);
    expect(Math.max(...s.size)).toBeLessThanOrEqual(2048);
  });

  it('ergeben als Bruchmosaik ein nahtloses Muster aus Stücken und Fugen', () => {
    const m = tileMaps({ tiles: { ...tilesOf({ material: 'tile-broken' })!, jointColor: '#ffffff' }, look: 'broken', color: '#402010' }), [W, H] = m.size;
    const joint = (x: number, y: number) => m.color[(y * W + x) * 4 + 2] > 150;
    let share = 0, seam = 0, inner = 0;
    for (let y = 0; y < H; y++) { for (let x = 0; x < W; x += 7) share += Number(joint(x, y)); seam += Number(joint(W - 1, y) !== joint(0, y)); inner += Number(joint(700, y) !== joint(701, y)); }
    expect(share / (H * Math.ceil(W / 7))).toBeGreaterThan(0.08);
    expect(share / (H * Math.ceil(W / 7))).toBeLessThan(0.4);
    // Über den Rand hinweg ändert sich nicht mehr als zwischen zwei Spalten mitten im Bild.
    expect(seam).toBeLessThan(inner * 2 + 20);
  });

  it('zeigen Farbe, Fuge und Versatz an der richtigen Stelle', () => {
    const tiles = { ...plain, width: 0.2, height: 0.1, joint: 0.004, jointColor: '#000000', bond: 'half' as const }, m = tileMaps({ tiles, look: 'plain', color: '#cc2200' });
    const at = (map: Uint8Array, x: number, y: number) => [...map.subarray(...[0, 3].map((k) => (Math.floor((y / m.span[1]) * m.size[1]) * m.size[0] + Math.floor((x / m.span[0]) * m.size[0])) * 4 + k) as [number, number])];
    const [r, g, b] = at(m.color, 0.1, 0.05);
    expect(Math.abs(r - 0xcc)).toBeLessThan(6);
    expect(Math.abs(g - 0x22)).toBeLessThan(6);
    expect(b).toBeLessThan(4);
    // Senkrechte Fuge der ersten Reihe bei 20,2 cm, in der zweiten um die halbe Breite versetzt.
    expect(at(m.color, 0.202, 0.05)[0]).toBe(0);
    expect(at(m.color, 0.202, 0.154)[0]).toBeGreaterThan(190);
    expect(at(m.color, 0.1, 0.154)[0]).toBe(0);
    expect(at(m.color, 0.1, 0.102)[0]).toBe(0);
    // Glasur glänzt, Fuge nicht. Linke Kante der Fliese fällt nach links ab, untere nach unten.
    expect(at(m.rough, 0.1, 0.05)[1]).toBeLessThan(40);
    expect(at(m.rough, 0.202, 0.05)[1]).toBeGreaterThan(200);
    expect(at(m.normal, 0.0004, 0.05)[0]).toBeLessThan(110);
    expect(at(m.normal, 0.1, 0.0004)[1]).toBeLessThan(110);
  });
});

it('Jedes Material hat entweder eine Textur oder Vorgaben für Fliesen', () => {
  for (const m of MATERIALS) expect(!!m.texture).toBe(!m.tiles);
  expect(new Set(MATERIALS.map((m) => m.id)).size).toBe(MATERIALS.length);
});

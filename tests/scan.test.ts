import { describe, expect, it } from 'bun:test';
import example from './beispiel.raumscan.json';
import type { AssetLookup } from '../shared/assets.ts';
import { wallBehind } from '../shared/furniture.ts';
import { emptyProject, type Vec2 } from '../shared/model.ts';
import { resolveParams } from '../shared/models.ts';
import vorwand from '../src/models/vorwand.ts';
import { CommandError, execute } from '../shared/commands.ts';
import { wallFrame } from '../shared/geometry.ts';

const load = (scan: object, p = emptyProject('t', 'Test')) => execute(p, [{ command: 'import_scan', args: scan }]);
const code = (scan: object) => {
  try { load(scan); } catch (e) { return (e as CommandError).code; }
  return null;
};

// Die Datei stammt aus der iPhone-App: "swift test" in ios/Kern schreibt und prüft sie.
describe('Raumscan', () => {
  it('übernimmt Wände und Öffnungen aus der Datei der App', () => {
    const { project: p, changed, notes } = load(example), room = p.rooms[0];
    expect(changed[0]).toBe(room.id);
    expect(room.name).toBe(example.name);
    expect(room.height).toBe(example.height);
    example.walls.forEach((w, i) => { if ('measured' in w) expect(wallFrame(room, i).length).toBeCloseTo(w.measured!, 2); });
    expect(room.openings.map((o) => [o.type, o.wall, o.offset])).toEqual(example.openings.map((o) => [o.type as never, `${room.id}.w${o.wall}`, o.offset]));
    expect(notes.join()).toContain('Nicht mit dem Laser nachgemessen');
  });

  it('stellt jeden weiteren Scan neben die vorhandenen Räume', () => {
    const once = load(example).project, twice = load(example, once).project;
    expect(twice.rooms).toHaveLength(2);
    expect(Math.min(...twice.rooms[1].points.map((q) => q[0]))).toBeGreaterThan(Math.max(...twice.rooms[0].points.map((q) => q[0])));
  });

  it('lehnt widersprüchliche Dateien ab', () => {
    expect(code({ ...example, corners: [...example.corners].reverse() })).toBe('invalid_scan');
    expect(code({ ...example, walls: example.walls.slice(1) })).toBe('invalid_scan');
    expect(code({ ...example, openings: [{ ...example.openings[0], wall: 99 }] })).toBe('invalid_scan');
    expect(code({ ...example, version: 2 })).toBe('invalid_arguments');
  });
});

describe('Raum durch Scan ersetzen', () => {
  // Zimmer mit ausgespartem Bad in der Ecke. Die Badtür gehört dem Zimmer.
  const home = () => execute(emptyProject('t', 'Test'), [
    { command: 'create_room', args: { name: 'Zimmer', id: 'z', points: [[0, 0], [0, 1.4], [1.7, 1.4], [1.7, 3.1], [5.8, 3.1], [5.8, 0]], height: 2.4 } },
    { command: 'create_room', args: { name: 'Bad', id: 'b', points: [[0, 1.52], [0, 3.1], [1.55, 3.1], [1.55, 1.52]], height: 2.4 } },
    { command: 'add_opening', args: { type: 'door', wall: 'z.w2', id: 'bad', offset: 0.4, width: 0.75 } },
    { command: 'add_opening', args: { type: 'door', wall: 'z.w6', id: 'eingang', offset: 0.6, width: 0.95, color: '#224466' } },
    { command: 'add_opening', args: { type: 'window', wall: 'z.w4', id: 'fenster', offset: 1.5, width: 1.2 } },
    { command: 'add_opening', args: { type: 'window', wall: 'z.w6', id: 'oberlicht', offset: 4, width: 1, height: 0.3, sill: 1.9 } },
    { command: 'update_wall', args: { wall: 'z.w4', finish: { material: 'paint', color: '#c08040' } } },
    { command: 'add_marker', args: { wall: 'z.w5', offset: 1, note: 'Regal' } },
  ]).project;

  /** Aufmaß als Datei der App: um quarter Vierteldrehungen und angle Grad gedreht, die Zählung beginnt bei Ecke start. */
  const scanOf = (points: Vec2[], openings: object[], { angle = 0, start = 0, height = 2.43 } = {}) => {
    const n = points.length, r = (angle * Math.PI) / 180;
    const corners = points.map((_, i) => points[(i + start) % n]).map(([x, y]) => [x * Math.cos(r) - y * Math.sin(r) + 3, x * Math.sin(r) + y * Math.cos(r) - 7]);
    return { format: 'raumplaner-scan', version: 1, name: 'Scan', height, corners, walls: corners.map(() => ({ scanned: 2, measured: 2.01 })), openings: openings.map((o: any) => ({ ...o, wall: ((o.wall - 1 - start + n) % n) + 1 })) };
  };
  const real: Vec2[] = [[0, 0], [0, 1.45], [1.72, 1.45], [1.72, 3.12], [5.91, 3.12], [5.91, 0]];
  const seen = [
    { type: 'passage', wall: 2, offset: 0.43, width: 0.74, height: 2, sill: 0 },
    { type: 'window', wall: 4, offset: 1.55, width: 1.25, height: 1.3, sill: 0.92 },
    { type: 'door', wall: 6, offset: 0.66, width: 0.96, height: 2.02, sill: 0 },
  ];
  const replace = (scan: object, args = {}, room = 'z') => execute(home(), [{ command: 'replace_with_scan', args: { room, scan, ...args } }]);

  it('findet die Lage unabhängig von Drehung und Zählung der Wände', () => {
    for (const angle of [0, 90, 180, 270, 37]) for (const start of [0, 2, 5]) {
      const room = replace(scanOf(real, seen, { angle, start })).project.rooms[0];
      expect(room.walls.map((w) => w.id)).toEqual(['z.w1', 'z.w2', 'z.w3', 'z.w4', 'z.w5', 'z.w6']);
      [1.45, 1.72, 1.67, 4.19, 3.12, 5.91].forEach((l, i) => expect(wallFrame(room, i).length).toBeCloseTo(l, 3));
      // Die Wände zum Bad bleiben liegen, der Rest wächst nach außen.
      expect(room.points[2][0]).toBeCloseTo(1.7, 3);
      expect(room.points[2][1]).toBeCloseTo(1.4, 3);
      expect(room.points[0]).toEqual([expect.closeTo(-0.02, 3), expect.closeTo(-0.05, 3)]);
    }
  });

  it('behält IDs, Oberflächen, Markierungen und Aussehen, übernimmt die Maße', () => {
    const { project: p, notes } = replace(scanOf(real, seen)), room = p.rooms[0], of = (id: string) => room.openings.find((o) => o.id === `z.${id}`)!;
    expect(room.name).toBe('Zimmer');
    expect(room.height).toBe(2.43);
    expect(room.walls[3].finish?.color).toBe('#c08040');
    expect(room.markers[0].position[0]).toBeCloseTo(5.89, 3);
    expect(of('eingang')).toMatchObject({ width: 0.96, height: 2.02, color: '#224466' });
    expect(of('fenster')).toMatchObject({ width: 1.25, sill: 0.92 });
    expect(p.rooms[1]).toEqual(home().rooms[1]);
    expect(notes.join('\n')).not.toContain('ist neu');
  });

  it('baut die Tür des Nachbarraums nicht doppelt ein und lässt Unerkanntes stehen', () => {
    const room = replace(scanOf(real, seen)).project.rooms[0];
    expect(room.openings.map((o) => o.id).sort()).toEqual(['z.bad', 'z.eingang', 'z.fenster', 'z.oberlicht']);
    const bath = replace(scanOf([[0, 0], [0, 1.6], [1.5, 1.6], [1.5, 0]], [{ type: 'door', wall: 4, offset: 0.4, width: 0.75, height: 2, sill: 0 }], { angle: 90 }), {}, 'b');
    expect(bath.project.rooms[1].openings).toEqual([]);
    expect(bath.notes.join()).toContain('"z.bad" gehört zum Nachbarraum');
    // Rechte und untere Wand grenzen ans Zimmer.
    expect(bath.project.rooms[1].points).toEqual([[0.05, 1.52], [0.05, 3.12], [1.55, 3.12], [1.55, 1.52]]);
  });

  it('lässt auf Wunsch vorhandene Türen und Fenster, wie sie sind', () => {
    const room = replace(scanOf(real, seen), { openings: 'keep' }).project.rooms[0], before = home().rooms[0];
    for (const o of before.openings) expect(room.openings.find((x) => x.id === o.id)).toMatchObject({ width: o.width, height: o.height, sill: o.sill });
  });

  it('nimmt neue Wandstücke und Öffnungen auf', () => {
    const niche: Vec2[] = [[0, 0], [0, 1.4], [1.7, 1.4], [1.7, 3.1], [3, 3.1], [3, 2.8], [3.5, 2.8], [3.5, 3.1], [5.8, 3.1], [5.8, 0]];
    const { project: p, notes } = replace(scanOf(niche, [{ type: 'window', wall: 9, offset: 1, width: 0.8, height: 1, sill: 1 }], { angle: 180 })), room = p.rooms[0];
    expect(new Set(room.walls.map((w) => w.id)).size).toBe(10);
    expect(room.walls[0].id).toBe('z.w1');
    expect(notes.join('\n')).toContain('ist neu');
  });

  it('dreht mit turn weiter und meldet unpassende Räume', () => {
    const box: Vec2[] = [[0, 0], [0, 1.58], [1.55, 1.58], [1.55, 0]], a = replace(scanOf(box, []), {}, 'b').project.rooms[1], b = replace(scanOf(box, []), { turn: 1 }, 'b').project.rooms[1];
    expect(wallFrame(a, 0).length).toBeCloseTo(1.58, 3);
    expect(wallFrame(b, 0).length).toBeCloseTo(1.55, 3);
    expect(() => replace(scanOf([[0, 0], [0, 9], [9, 9], [9, 0]], []), {}, 'b')).toThrow();
  });

  // Vorwand mit Spülkasten in der oberen linken Ecke des Bads.
  const assets: AssetLookup = {
    choose: (asset, { params, previous }) => ({ asset, version: 'x', name: vorwand.name, size: vorwand.size(resolveParams(vorwand.params, { ...previous, ...(params as object) })), params: { ...previous, ...(params as object) } }),
    current: () => null,
  };
  const box = (width: number, depth = 0.2) => ({ ...scanOf([[0, 0], [0, 1.58], [1.55, 1.58], [1.55, 0]], []), projections: [{ wall: 1, offset: 1.58 - width, width, depth, height: 1.2 }] });

  it('stellt einen Vorsprung als Vorwand auf und verdoppelt ihn beim nächsten Scan nicht', () => {
    const first = execute(home(), [{ command: 'replace_with_scan', args: { room: 'b', scan: box(0.7) } }], assets).project, f = first.rooms[1].furniture;
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ id: 'b.vorwand', size: [0.7, 0.2, 1.2], rotation: 90, elevation: 0 });
    expect(wallBehind(first.rooms[1], f[0])).toEqual({ index: 0, offset: 0.88, distance: 0 });
    const second = execute(first, [{ command: 'replace_with_scan', args: { room: 'b', scan: box(0.72, 0.21) } }], assets).project.rooms[1];
    expect(second.furniture).toHaveLength(1);
    expect(second.furniture[0].size).toEqual([0.72, 0.21, 1.2]);
    expect(wallBehind(second, second.furniture[0])).toEqual({ index: 0, offset: 0.86, distance: 0 });
  });

  it('nimmt Vorsprünge auch beim Import mit und lehnt falsche Wandnummern ab', () => {
    const p = execute(emptyProject('t', 'Test'), [{ command: 'import_scan', args: box(0.7) }], assets).project;
    expect(p.rooms[0].furniture.map((f) => f.asset)).toEqual(['vorwand']);
    const wrong = box(0.7);
    wrong.projections[0].wall = 5;
    expect(() => execute(emptyProject('t', 'Test'), [{ command: 'import_scan', args: wrong }], assets)).toThrow('widersprechen');
  });
});

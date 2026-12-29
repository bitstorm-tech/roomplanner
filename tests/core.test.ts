import { describe, expect, it } from 'bun:test';
import { emptyProject, type Project } from '../shared/model.ts';
import { CommandError, execute, type CommandCall } from '../shared/commands.ts';
import { ceilingHeightAt, ceilingPieces, glassBlockGrid, outerCorners, signedArea, sunPosition, wallFacing, wallFrame, wallHoles, wallTop } from '../shared/geometry.ts';
import { describeProject } from '../shared/describe.ts';
import { resolveView } from '../shared/camera.ts';

const run = (calls: CommandCall[], p: Project = emptyProject('t', 'Test')) => execute(p, calls);
const c = (command: string, args: object): CommandCall => ({ command, args });
const code = (f: () => unknown) => {
  try { f(); } catch (e) { return (e as CommandError).code; }
  return null;
};
const area = (p: Project, i = 0) => Math.abs(signedArea(p.rooms[i].points));

describe('Raumformen', () => {
  it('legt ein Rechteck mit Innenmaßen und Himmelsrichtungen an', () => {
    const { project: p } = run([c('create_room', { name: 'Wohnzimmer', size: { width: 5, depth: 4 } })]);
    expect(area(p)).toBeCloseTo(20);
    expect([0, 1, 2, 3].map((i) => wallFacing(p.rooms[0], i, 0))).toEqual(['West', 'Nord', 'Ost', 'Süd']);
    expect(wallFrame(p.rooms[0], 1).length).toBeCloseTo(5);
    expect(wallFacing(p.rooms[0], 1, 90)).toBe('Ost');
  });

  it('dreht Punkte gegen den Uhrzeigersinn um', () => {
    const { project: p } = run([c('create_room', { name: 'R', points: [[0, 0], [4, 0], [4, 3], [0, 3]] })]);
    expect(signedArea(p.rooms[0].points)).toBeLessThan(0);
  });

  it('schreitet Wände ab, ergänzt die letzte und gleicht Messfehler aus', () => {
    const a = run([c('create_room', { name: 'L', walls: [{ length: 4 }, { length: 5 }, { length: 2 }, { length: 2, turn: -90 }, { length: 2 }] })]);
    expect(a.project.rooms[0].points).toHaveLength(6);
    expect(area(a.project)).toBeCloseTo(4 * 5 - 2 * 2);
    expect(a.notes[0]).toContain('3 m');
    const b = run([c('create_room', { name: 'R', walls: [{ length: 4.02 }, { length: 5 }, { length: 4 }, { length: 4.97 }] })]);
    expect(b.project.rooms[0].points).toHaveLength(4);
    expect(b.notes[0]).toContain('Abweichung');
  });

  it('lehnt überkreuzte und überlappende Räume ab', () => {
    expect(code(() => run([c('create_room', { name: 'X', points: [[0, 0], [4, 3], [4, 0], [0, 3]] })]))).toBe('invalid_polygon');
    expect(code(() => run([c('create_room', { name: 'A', size: { width: 4, depth: 4 } }), c('create_room', { name: 'B', size: { width: 4, depth: 4 }, at: [2, 2] })]))).toBe('rooms_overlap');
  });
});

describe('Wände', () => {
  const base = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 } }), c('add_opening', { type: 'window', wall: 'a.w2', offset: 1 }), c('add_opening', { type: 'door', wall: 'a.w4', offset: 1 })]).project;

  it('setzt eine Wandlänge und behält rechte Winkel', () => {
    const { project: p } = run([c('update_wall', { wall: 'a.w2', length: 6 })], base);
    expect(area(p)).toBeCloseTo(24);
    // Die Tür in der Südwand bleibt an ihrem Platz: Welt-x vorher 5 - 1 = 4.
    expect(p.rooms[0].openings[1].offset).toBeCloseTo(2);
  });

  it('verschiebt eine Wand, das Fenster bleibt stehen', () => {
    const { project: p } = run([c('update_wall', { wall: 'a.w1', move: 0.5 })], base);
    expect(area(p)).toBeCloseTo(22);
    expect(p.rooms[0].openings[0].offset).toBeCloseTo(1.5);
  });

  it('baut Vorsprung und Nische ein und ordnet Öffnungen neu zu', () => {
    const { project: p } = run([c('add_projection', { wall: 'a.w2', offset: 3, width: 0.5, depth: 0.4 })], base);
    expect(p.rooms[0].points).toHaveLength(8);
    expect(area(p)).toBeCloseTo(20 - 0.2);
    const q = run([c('add_projection', { wall: 'a.w2', offset: 0, width: 0.6, depth: 0.4 })], base).project;
    expect(area(q)).toBeCloseTo(20 - 0.24);
    const win = q.rooms[0].openings[0];
    expect(win.offset).toBeCloseTo(0.4);
    const r = run([c('add_projection', { wall: 'a.w2', offset: 4.4, width: 0.6, depth: -0.3 })], base).project;
    expect(area(r)).toBeCloseTo(20 + 0.18);
    expect(code(() => run([c('add_projection', { wall: 'a.w2', offset: 1.5, width: 0.6, depth: 0.3 })], base))).toBe('projection_hits_opening');
  });
});

describe('Öffnungen', () => {
  const room = c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 } });
  it('setzt Glasbausteine in ein bestehendes Fenster und bewahrt die Flügelzahl beim Wechsel zurück', () => {
    const p = run([room, c('add_opening', { type: 'window', wall: 'a.w1', width: 0.99, height: 0.49, leaves: 2 })]).project;
    const original = p.rooms[0].openings[0], opening = original.id;
    const q = run([c('update_opening', { opening, style: 'glass-block' })], p).project;
    const field = q.rooms[0].openings[0];
    expect(field).toEqual({ ...original, style: 'glass-block' });
    expect(glassBlockGrid(field)).toEqual({ columns: 4, rows: 2, pitchX: 0.2475, pitchY: 0.245 });
    expect(run([c('update_opening', { opening, style: 'flush' })], q).project.rooms[0].openings[0]).toEqual(original);
  });
  it('erlaubt Glasbausteine nur für Fenster', () => {
    for (const type of ['door', 'passage']) {
      expect(code(() => run([room, c('add_opening', { type, wall: 'a.w1', style: 'glass-block' })]))).toBe('invalid_style');
    }
  });
  it('positioniert von links, rechts und mittig', () => {
    const { project: p } = run([room, c('add_opening', { type: 'window', wall: 'a.w2', offsetRight: 0.5, width: 1 }), c('add_opening', { type: 'door', wall: 'a.w4' })]);
    expect(p.rooms[0].openings[0].offset).toBeCloseTo(3.5);
    expect(p.rooms[0].openings[1].offset).toBeCloseTo((5 - 0.885) / 2);
  });
  it('meldet verständliche Fehler', () => {
    expect(code(() => run([room, c('add_opening', { type: 'door', wall: 'a.w1', offset: 3.5 })]))).toBe('opening_outside_wall');
    expect(code(() => run([room, c('add_opening', { type: 'door', wall: 'a.w1', offset: 1 }), c('add_opening', { type: 'window', wall: 'a.w1', offset: 1.2 })]))).toBe('openings_overlap');
    expect(code(() => run([room, c('add_opening', { type: 'door', wall: 'a.w1', heigth: 2 })]))).toBe('invalid_arguments');
    expect(code(() => run([room, c('add_opening', { type: 'window', wall: 'a.w1', sill: 1.5 })]))).toBe('opening_too_high');
    try { run([c('create_room', { name: 'B', size: { width: 412, depth: 350 } })]); } catch (e) { expect((e as CommandError).hint).toContain('Zentimetern'); }
  });
  it('ist atomar und erlaubt ungültige Zwischenstände', () => {
    const p = run([room]).project;
    expect(code(() => run([c('update_room', { room: 'a', name: 'Neu' }), c('delete_opening', { opening: 'x' })], p))).toBe('opening_not_found');
    expect(p.rooms[0].name).toBe('A');
    const q = run([room, c('create_room', { name: 'B', id: 'b', size: { width: 2, depth: 2 }, at: [1, 1] }), c('update_room', { room: 'b', moveTo: [8, 0] })]);
    expect(q.project.rooms).toHaveLength(2);
  });
});

describe('Mehrere Räume', () => {
  const { project: p } = run([
    c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 }, wallThickness: 0.2 }),
    c('create_room', { name: 'B', id: 'b', size: { width: 3, depth: 2 }, attachTo: { wall: 'a.w3', offset: 0 } }),
    c('add_opening', { type: 'door', wall: 'a.w3', offset: 0.5 }),
  ]);
  it('setzt den Nachbarraum mit Wanddicke Abstand an', () => {
    const b = p.rooms[1];
    expect(Math.min(...b.points.map((q) => q[0]))).toBeCloseTo(5.2);
    expect(area(p, 1)).toBeCloseTo(6);
    const d = describeProject(p);
    expect(d.rooms[0].walls[2].sharedWith[0]).toMatchObject({ gap: 0.2, from: 0, to: 3 });
  });
  it('spart die Tür auch auf der anderen Seite aus, an derselben Stelle', () => {
    const b = p.rooms[1], i = b.walls.findIndex((_, k) => wallHoles(p, b, k).length > 0);
    const h = wallHoles(p, b, i)[0], f = wallFrame(b, i);
    expect(h.own).toBe(false);
    const y = f.start[1] + f.dir[1] * h.to;
    expect(y).toBeCloseTo(4 - 0.5);
    expect(wallHoles(p, p.rooms[0], 2)[0].depth).toBeCloseTo(0.2);
  });
  it('teilt die Zwischenwand je zur Hälfte', () => {
    expect(outerCorners(p, p.rooms[0])[2].thickness).toBeCloseTo(0.1);
  });
});

describe('Dachschräge', () => {
  const { project: p } = run([c('create_room', { name: 'D', id: 'd', size: { width: 5, depth: 4 }, height: 2.5, slopes: [{ wall: 'w1', kneeHeight: 1, angle: 45 }] })]);
  const r = p.rooms[0];
  it('berechnet Höhe, Wandprofil und Deckenflächen', () => {
    expect(ceilingHeightAt(r, [0, 2])).toBeCloseTo(1);
    expect(ceilingHeightAt(r, [3, 2])).toBeCloseTo(2.5);
    expect(wallTop(r, 1).map((t) => t.map((v) => +v.toFixed(3)))).toEqual([[0, 1], [1.5, 2.5], [5, 2.5]]);
    expect(ceilingPieces(r).reduce((s, q) => s + Math.abs(signedArea(q.polygon)), 0)).toBeCloseTo(20);
  });
});

describe('Licht und Kamera', () => {
  it('hält die Kamera unter Dachschrägen im Raum', () => {
    const { project: p } = run([c('create_room', { name: 'D', id: 'd', size: { width: 4.6, depth: 5.2 }, height: 2.6, slopes: [{ wall: 'w1', kneeHeight: 1, angle: 42 }] })]);
    for (const spec of [0, 1, 2, 3].map((corner) => ({ view: 'room' as const, corner })).concat([{ view: 'wall', wall: 'd.w3' } as any])) {
      const { position: [x, y, z] } = resolveView(p, spec);
      expect(ceilingHeightAt(p.rooms[0], [x, y])).toBeGreaterThan(z + 0.1);
    }
  });
  it('stellt den Sichtpunkt unabhängig von der Raumhöhe auf 1,7 m', () => {
    for (const height of [2, 2.3, 2.5, 3.4]) {
      const { project: p } = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 }, height })]);
      expect(resolveView(p, { view: 'room' }).position[2]).toBe(1.7);
    }
  });
  it('bleibt mit dem Sichtpunkt unter einer Decke, die zu niedrig zum Stehen ist', () => {
    const { project: p } = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 }, height: 1.8 })]);
    expect(resolveView(p, { view: 'room' }).position[2]).toBeCloseTo(1.6);
  });
  it('warnt nicht, wenn die Tür im Nachbarraum liegt', () => {
    const { warnings } = run([
      c('create_room', { name: 'A', id: 'a', size: { width: 4, depth: 4 } }),
      c('create_room', { name: 'B', id: 'b', size: { width: 3, depth: 3 }, attachTo: { wall: 'a.w3' } }),
      c('add_opening', { type: 'door', wall: 'a.w3', offset: 1 }),
    ]);
    expect(warnings).toEqual([]);
  });
  it('kennt den Sonnenstand', () => {
    const noon = sunPosition(50, 6, 21, 12);
    expect(noon.azimuth).toBeCloseTo(180, 0);
    expect(noon.elevation).toBeCloseTo(63.4, 0);
    expect(sunPosition(50, 6, 21, 8).azimuth).toBeLessThan(120);
  });
  it('stellt die Raumkamera in den Raum', () => {
    const { project: p } = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 } })]);
    for (const spec of [{ view: 'room' as const }, { view: 'wall' as const, wall: 'a.w2' }]) {
      const v = resolveView(p, spec);
      expect(v.position[0]).toBeGreaterThan(0);
      expect(v.position[0]).toBeLessThan(5);
      expect(v.position[1]).toBeGreaterThan(0);
      expect(v.position[1]).toBeLessThan(4);
    }
  });
});

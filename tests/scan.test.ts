import { describe, expect, it } from 'bun:test';
import example from './beispiel.raumscan.json';
import { emptyProject } from '../shared/model.ts';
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

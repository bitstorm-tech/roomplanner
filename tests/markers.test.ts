import { describe, expect, it } from 'bun:test';
import { emptyProject, type Project } from '../shared/model.ts';
import { CommandError, execute, type CommandCall } from '../shared/commands.ts';
import { describeProject, summarize } from '../shared/describe.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { dragMarker, markerPlace, spotFromHit, spotInPlan } from '../shared/markers.ts';

const c = (command: string, args: object): CommandCall => ({ command, args });
const run = (calls: CommandCall[], p: Project = emptyProject('t', 'Test')) => execute(p, calls);
const code = (f: () => unknown) => { try { f(); } catch (e) { return (e as CommandError).code; } return null; };
// a: 5 × 4 m, w1 West, w2 Nord, w3 Ost, w4 Süd.
const base = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 } })]).project;
const set = (args: object, p = base) => run([c('add_marker', args)], p);

describe('Markierungen setzen', () => {
  it('nummeriert, beschreibt und zeichnet sie', () => {
    const { project: p, changed } = run([c('add_marker', { wall: 'a.w2', offset: 1.2, height: 1.5, note: ' Bild <groß> ' }), c('add_marker', { room: 'a', at: [2, 1] })], base);
    expect(changed).toEqual(['a', 'a.marker1', 'a.marker2']);
    const [wall, floor] = describeProject(p).rooms[0].markers;
    expect(wall).toMatchObject({ id: 'a.marker1', note: 'Bild <groß>', position: [1.2, 4], height: 1.5, on: 'wall', nearestWall: { wall: 'a.w2', offset: 1.2, offsetRight: 3.8, distance: 0 } });
    expect(floor).toMatchObject({ on: 'floor', nearestWall: { wall: 'a.w4', offset: 3, distance: 1 } });
    expect(summarize(p)[0].markers).toEqual(['a.marker1 („Bild <groß>“): an a.w2, offset 1.2, Höhe 1.5', 'a.marker2 (ohne Notiz): auf dem Boden [2, 1]']);
    expect(floorplanSvg(p)).toContain('>marker2</text>');
  });

  it('vergibt die Nummer einer erledigten Markierung nicht neu, solange spätere offen sind', () => {
    const p = run([c('add_marker', { room: 'a', at: [1, 1] }), c('add_marker', { room: 'a', at: [2, 1] }), c('delete_marker', { marker: 'a.marker1' }), c('add_marker', { room: 'a', at: [3, 1] })], base).project;
    expect(p.rooms[0].markers.map((m) => m.id)).toEqual(['a.marker2', 'a.marker3']);
  });

  it('ändert, entfernt und prüft', () => {
    const p = set({ room: 'a', at: [2, 1], note: 'Lampe' }).project;
    const q = run([c('update_marker', { marker: 'a.marker1', height: 2.5 })], p).project.rooms[0];
    expect(q.markers[0]).toMatchObject({ note: 'Lampe', position: [2, 1], height: 2.5 });
    expect(markerPlace(q, q.markers[0]).on).toBe('ceiling');
    expect(run([c('delete_marker', { marker: 'a.marker1' })], p).project.rooms[0].markers).toEqual([]);
    expect(code(() => set({ room: 'a', at: [6, 1] }))).toBe('marker_outside_room');
    expect(code(() => set({ wall: 'a.w2', offset: 5.5 }))).toBe('marker_outside_room');
    expect(code(() => set({ room: 'a', at: [2, 1], height: 3 }))).toBe('marker_outside_room');
    expect(code(() => set({ room: 'a' }))).toBe('position_required');
    expect(code(() => set({ wall: 'a.w2' }))).toBe('position_required');
    expect(code(() => run([c('delete_marker', { marker: 'x' })], p))).toBe('marker_not_found');
  });

  it('geht mit Wand und Raum mit und meldet, was außerhalb liegt', () => {
    const p = run([c('add_marker', { wall: 'a.w2', offset: 1, height: 1 }), c('add_marker', { room: 'a', at: [2, 3.5] })], base).project;
    expect(run([c('update_wall', { wall: 'a.w2', move: 0.5 })], p).project.rooms[0].markers.map((m) => m.position)).toEqual([[1, 4.5], [2, 3.5]]);
    expect(run([c('update_wall', { wall: 'a.w2', move: -1 })], p).warnings.join()).toContain('"a.marker2" liegt nicht mehr im Raum');
    const moved = run([c('update_room', { room: 'a', rotate: 90, moveBy: [3, 1] })], p).project.rooms[0];
    expect(markerPlace(moved, moved.markers[0])).toMatchObject({ on: 'wall', near: { index: 1 } });
    expect(markerPlace(moved, moved.markers[0]).near!.offset).toBeCloseTo(1);
  });
});

describe('Klicks', () => {
  it('rastet im Grundriss an Wänden ein, auch beim Klick auf die Wand selbst', () => {
    expect(spotInPlan(base, [2.02, 1.99], 0.05)).toEqual({ room: 'a', at: [2, 2], height: 0 });
    expect(spotInPlan(base, [1.21, 3.93], 0.05)).toEqual({ wall: 'a.w2', offset: 1.2, height: 0 });
    expect(spotInPlan(base, [1.21, 4.08], 0.05)).toEqual({ wall: 'a.w2', offset: 1.2, height: 0 });
    expect(spotInPlan(base, [9, 9], 0.05)).toBeNull();
  });

  it('behält beim Ziehen die Höhe an der Wand', () => {
    const p = set({ wall: 'a.w2', offset: 1, height: 1.5 }).project, r = p.rooms[0];
    expect(dragMarker(r, r.markers[0], [0.5, -0.04], 0.05)).toEqual({ marker: 'a.marker1', wall: 'a.w2', offset: 1.5 });
    const free = run([c('update_marker', dragMarker(r, r.markers[0], [0.5, -1], 0.05))], p).project.rooms[0].markers[0];
    expect(free).toMatchObject({ position: [1.5, 3], height: 1.5 });
  });

  it('überträgt Treffer der 3D-Ansicht auf Innenfläche, Boden und Decke', () => {
    // Auf der Sockelleiste, 14 mm vor der Wand.
    expect(spotFromHit(base, { room: 'a', wall: 'a.w2' }, [2, 3.986], 0.03)).toEqual({ wall: 'a.w2', offset: 2, height: 0.03 });
    expect(spotFromHit(base, { room: 'a' }, [2, 1], 2.5)).toEqual({ room: 'a', at: [2, 1], height: 2.5 });
    expect(spotFromHit(base, {}, [2, 1], 0)).toBeNull();
  });
});

import { describe, expect, it } from 'bun:test';
import { emptyProject, type Project } from '../shared/model.ts';
import { execute, type CommandCall } from '../shared/commands.ts';
import { dimensionsOf, type Surface } from '../shared/dimensions.ts';

const c = (command: string, args: object): CommandCall => ({ command, args });
const run = (calls: CommandCall[], p: Project = emptyProject('t', 'Test')) => execute(p, calls).project;
// a: 5 × 4 m, w1 West, w2 Nord, w3 Ost, w4 Süd.
const base = run([c('create_room', { name: 'A', id: 'a', size: { width: 5, depth: 4 }, height: 2.5 }), c('add_opening', { type: 'window', wall: 'a.w2', width: 1.2, height: 1, sill: 0.9, offset: 2 })]);
const win = base.rooms[0].openings[0].id;
const dim = (p: Project, x: Surface, key: string) => dimensionsOf(p, x).find((d) => d.key === key)!;
const change = (p: Project, x: Surface, key: string, v: number) => run([dim(p, x, key).call(v)], p);

describe('Maße einer Wand', () => {
  it('verschiebt die Nachbarwand, der die Stelle näher liegt', () => {
    const right: Surface = { room: 'a', wall: 'a.w2', at: [4, 4, 0.5] }, left: Surface = { room: 'a', wall: 'a.w2', at: [1, 4, 0.5] };
    expect(dimensionsOf(base, right).map((d) => [d.label, d.value])).toEqual([['Länge', 5], ['Raumhöhe', 2.5]]);
    expect(dim(base, right, 'length')).toMatchObject({ from: [0, 4, 0.5], to: [5, 4, 0.5] });
    expect(dim(base, left, 'length')).toMatchObject({ from: [5, 4, 0.5], to: [0, 4, 0.5] });
    const r = change(base, right, 'length', 5.5).rooms[0], l = change(base, left, 'length', 5.5).rooms[0];
    expect([Math.min(...r.points.map((q) => q[0])), Math.max(...r.points.map((q) => q[0]))]).toEqual([0, 5.5]);
    expect([Math.min(...l.points.map((q) => q[0])), Math.max(...l.points.map((q) => q[0]))]).toEqual([-0.5, 5]);
    // Das Fenster bleibt an seinem Platz im Raum.
    expect([r.openings[0].offset, l.openings[0].offset]).toEqual([2, 2.5]);
  });

  it('misst neben einer Öffnung nur bis zu deren Kante', () => {
    const left: Surface = { room: 'a', wall: 'a.w2', at: [0.5, 4, 1.4] }, right: Surface = { room: 'a', wall: 'a.w2', at: [4, 4, 1.4] };
    expect(dimensionsOf(base, left).map((d) => [d.label, d.value])).toEqual([['Abstand', 2], ['Raumhöhe', 2.5]]);
    expect(dim(base, left, 'gap')).toMatchObject({ from: [0, 4, 1.4], to: [2, 4, 1.4] });
    expect(dim(base, right, 'gap')).toMatchObject({ from: [5, 4, 1.4], to: [3.2, 4, 1.4] });
    // Unter und über dem Fenster ist die Wand durchgehend.
    for (const z of [0.5, 2.2]) expect(dim(base, { ...left, at: [0.5, 4, z] }, 'length').value).toBe(5);
    expect(change(base, left, 'gap', 1.5).rooms[0].openings[0].offset).toBe(1.5);
    expect(change(base, right, 'gap', 1).rooms[0].openings[0].offset).toBeCloseTo(2.8);
    // Rückt das Fenster über die ausgewählte Stelle, bleibt dasselbe Maß stehen.
    expect(dim(change(base, left, 'gap', 0.4), left, 'gap').value).toBeCloseTo(0.4);
  });

  it('verschiebt zwischen zwei Öffnungen die nähere', () => {
    const p = run([c('add_opening', { type: 'window', wall: 'a.w2', width: 0.5, height: 1, sill: 0.9, offset: 4 })], base), x: Surface = { room: 'a', wall: 'a.w2', at: [3.9, 4, 1.4] };
    expect(dim(p, x, 'gap').value).toBeCloseTo(0.8);
    expect(change(p, x, 'gap', 0.6).rooms[0].openings.map((o) => o.offset)).toEqual([2, 3.8]);
    expect(change(p, { ...x, at: [3.3, 4, 1.4] }, 'gap', 0.6).rooms[0].openings.map((o) => o.offset)).toEqual([2.2, 4]);
  });

  it('beachtet auch Öffnungen, die zum Nachbarraum gehören', () => {
    // b liegt nördlich von a, das Fenster steckt in dessen Südwand: von a aus 1 m vom linken Wandende.
    const p = run([c('create_room', { name: 'B', id: 'b', points: [[0, 4.1], [0, 7], [5, 7], [5, 4.1]] }), c('add_opening', { type: 'window', style: 'glass-block', wall: 'b.w4', width: 1, height: 0.5, sill: 1.7, offset: 3 })], run([c('delete_opening', { opening: win })], base));
    const x: Surface = { room: 'a', wall: 'a.w2', at: [0.5, 4, 1.9] };
    expect(dim(p, x, 'gap')).toMatchObject({ from: [0, 4, 1.9], to: [1, 4, 1.9], value: 1 });
    const q = change(p, x, 'gap', 0.8);
    expect(dim(q, x, 'gap').value).toBeCloseTo(0.8);
    expect(q.rooms[1].openings[0].offset).toBeCloseTo(3.2);
  });

  it('ändert die Raumhöhe', () => {
    expect(change(base, { room: 'a', wall: 'a.w1', at: [0, 2, 1] }, 'height', 2.7).rooms[0].height).toBe(2.7);
  });
});

describe('Maße von Boden und Decke', () => {
  it('misst quer durch den Raum und trifft den eingegebenen Wert', () => {
    for (const part of ['floor', 'ceiling'])
      for (const at of [[1, 1, 0], [4, 3, 0]] as [number, number, number][])
        for (const [key, value] of [['length', 5], ['width', 4]] as const) {
          const x = { room: 'a', part, at };
          expect(dim(base, x, key).value).toBeCloseTo(value);
          expect(dim(change(base, x, key, value + 0.35), x, key).value).toBeCloseTo(value + 0.35);
        }
    expect(dimensionsOf(base, { room: 'a', part: 'ceiling', at: [1, 1, 2.5] })[0].label).toBe('Raumhöhe');
  });

  it('ändert in einem Raum mit Winkel nur den angeschauten Teil', () => {
    const p = run([c('create_room', { name: 'L', id: 'l', points: [[0, 0], [0, 4], [3, 4], [3, 2], [6, 2], [6, 0]] })]);
    const x: Surface = { room: 'l', part: 'floor', at: [2.5, 3, 0] };
    expect(dim(p, x, 'length').value).toBeCloseTo(3);
    const q = change(p, x, 'length', 3.4);
    expect(dim(q, x, 'length').value).toBeCloseTo(3.4);
    expect(dim(q, { ...x, at: [2.5, 1, 0] }, 'length').value).toBeCloseTo(6);
  });

  it('kommt mit schiefen Wänden zurecht', () => {
    const p = run([c('create_room', { name: 'S', id: 's', points: [[0, 0], [0, 4], [5, 4], [4, 0]] })]), x: Surface = { room: 's', part: 'floor', at: [3.5, 2, 0] };
    expect(dim(p, x, 'length').value).toBeCloseTo(4.5);
    expect(dim(change(p, x, 'length', 5), x, 'length').value).toBeCloseTo(5, 3);
  });
});

describe('Maße unter der Dachschräge', () => {
  const p = run([c('update_room', { room: 'a', slopes: [{ wall: 'a.w4', kneeHeight: 1, angle: 45 }] })], run([c('delete_opening', { opening: win })], base));
  it('setzt die Höhe genau an der angeschauten Stelle', () => {
    const x: Surface = { room: 'a', part: 'ceiling', at: [2, 0.8, 1.8] };
    expect(dimensionsOf(p, x).map((d) => [d.label, Math.round(d.value * 100)])).toEqual([['Höhe hier', 180]]);
    const q = change(p, x, 'height', 2);
    expect(q.rooms[0].slopes[0].kneeHeight).toBeCloseTo(1.2);
    expect(dim(q, x, 'height').value).toBeCloseTo(2);
  });
  it('nennt an der niedrigen Wand den Kniestock, gegenüber die Raumhöhe', () => {
    expect(dim(p, { room: 'a', wall: 'a.w4', at: [2, 0, 0.5] }, 'height')).toMatchObject({ label: 'Kniestock', value: 1 });
    expect(dim(p, { room: 'a', wall: 'a.w2', at: [2, 4, 0.5] }, 'height').label).toBe('Raumhöhe');
  });
});

describe('Maße einer Öffnung', () => {
  const x: Surface = { room: 'a', opening: win, at: [2.5, 4, 1.4] };
  it('zeigt Größe, Abstände und Brüstung', () => {
    expect(dimensionsOf(base, x).map((d) => [d.key, Math.round(d.value * 100)])).toEqual([['width', 120], ['height', 100], ['left', 200], ['right', 180], ['sill', 90]]);
    expect(dimensionsOf(base, { room: 'a', opening: win })).toHaveLength(5);
  });
  it('ändert jedes Maß für sich', () => {
    for (const [key, v] of [['width', 1.5], ['height', 1.2], ['left', 0.5], ['right', 0.4], ['sill', 1.1]] as const) expect(dim(change(base, x, key, v), x, key).value).toBeCloseTo(v);
  });
});

it('liefert nichts für Möbel, Markierungen und Verschwundenes', () => {
  for (const x of [{}, { room: 'a' }, { room: 'b', wall: 'b.w1' }, { room: 'a', opening: 'a.window9' }, { room: 'a', wall: 'a.w9', at: [1, 1, 1] }, { room: 'a', furniture: 'a.x', at: [1, 1, 1] }, { room: 'a', part: 'floor', at: [9, 9, 0] }] as Surface[]) expect(dimensionsOf(base, x)).toEqual([]);
});

import type { Marker, Project, Room, Vec2, Vec3 } from './model.ts';
import { add, ceilingHeightAt, distanceToSegment, dot, mul, pointInPolygon, round, sub, wallFrame, wallIndex } from './geometry.ts';
import { footprint } from './furniture.ts';

/** Bis zu diesem Abstand liegt eine Markierung auf einer Fläche. */
export const TOUCH = 0.01;
/** Im Grundriss rasten Markierungen bis zu diesem Abstand an der Wand ein. */
const SNAP = 0.1;
/** Bis zu diesem Abstand hinter der Innenfläche zählt ein Klick im Grundriss noch zur Wand. */
const WALL_DEPTH = 0.6;

/** Lage einer neuen Markierung, wie add_marker sie erwartet. */
export type MarkerSpot = { wall: string; offset: number; height: number } | { room: string; at: Vec2; height: number };

/** Nummer, unter der Mensch und Agent über die Markierung sprechen. */
export const markerNumber = (id: string) => id.slice(id.lastIndexOf('.marker') + 7);

/** Nächste Wand, vor der der Punkt liegt. */
export function nearestWall(room: Room, p: Vec2): { index: number; offset: number; distance: number } | null {
  let best: { index: number; offset: number; distance: number } | null = null;
  room.points.forEach((_, index) => {
    const f = wallFrame(room, index), rel = sub(p, f.start), offset = dot(rel, f.dir), distance = dot(rel, f.inward);
    if (offset < -TOUCH || offset > f.length + TOUCH || distance < -TOUCH || (best && best.distance <= distance)) return;
    best = { index, offset: Math.min(f.length, Math.max(0, offset)), distance: Math.max(0, distance) };
  });
  return best;
}

export const inRoom = (room: Room, p: Vec2) => pointInPolygon(p, room.points) || room.points.some((q, i) => distanceToSegment(p, q, room.points[(i + 1) % room.points.length]) <= TOUCH);

export interface MarkerPlace { on: 'wall' | 'ceiling' | 'furniture' | 'floor' | 'air'; furniture?: string; near: ReturnType<typeof nearestWall> }

/** Woran die Markierung sitzt. Wird aus der Lage abgeleitet und stimmt so auch nach Umbauten. */
export function markerPlace(room: Room, m: Pick<Marker, 'position' | 'height'>): MarkerPlace {
  const near = nearestWall(room, m.position);
  if (near && near.distance <= TOUCH) return { on: 'wall', near };
  if (m.height >= ceilingHeightAt(room, m.position) - TOUCH) return { on: 'ceiling', near };
  if (m.height <= TOUCH) return { on: 'floor', near };
  const f = room.furniture.find((x) => m.height > x.elevation - 0.02 && m.height < x.elevation + x.size[2] + 0.02 && pointInPolygon(m.position, footprint(x, 0.02)));
  return f ? { on: 'furniture', furniture: f.id, near } : { on: 'air', near };
}

/** Lage eines Möbels dieser Größe an der Markierung. */
export function furnitureSpot(room: Room, m: Marker, size: Vec3): { elevation: number } & ({ wall: string; offset: number } | { at: Vec2 }) {
  const { on, near } = markerPlace(room, m), [width, depth, height] = size;
  // An der Wand sitzt das Möbel mittig auf der Markierung, an der Decke hängt es darunter, sonst steht es darauf.
  const elevation = round(Math.max(0, on === 'wall' ? m.height - height / 2 : on === 'ceiling' ? m.height - height : m.height), 4);
  // Liegt die Markierung so dicht vor einer Wand, dass das Möbel hineinragen würde, rückt es mit der Rückseite heran.
  if (!near || near.distance > depth / 2 + (on === 'ceiling' ? 0 : SNAP)) return { at: m.position, elevation };
  const free = wallFrame(room, near.index).length - width;
  return { wall: room.walls[near.index].id, offset: round(free < 0 ? free / 2 : Math.min(free, Math.max(0, near.offset - width / 2)), 4), elevation };
}

/** Aufbereitete Angaben für Agenten. */
export function describeMarker(room: Room, m: Marker) {
  const { on, furniture, near } = markerPlace(room, m);
  return {
    ...m, on, ...(furniture ? { furniture } : {}),
    ...(near ? { nearestWall: { wall: room.walls[near.index].id, offset: round(near.offset), offsetRight: round(wallFrame(room, near.index).length - near.offset), distance: round(near.distance) } } : {}),
  };
}

/** Eine Zeile für Kurzfassungen. */
export function summarizeMarker(room: Room, m: Marker): string {
  const { on, furniture, near } = markerPlace(room, m), at = `[${m.position.map((v) => round(v)).join(', ')}]`;
  const place = on === 'wall' ? `an ${room.walls[near!.index].id}, offset ${round(near!.offset)}, Höhe ${round(m.height)}` : on === 'floor' ? `auf dem Boden ${at}` : `${on === 'ceiling' ? 'an der Decke' : furniture ? `an oder auf ${furniture}` : 'frei im Raum'} ${at}, Höhe ${round(m.height)}`;
  return `${m.id} (${m.note ? `„${m.note}“` : 'ohne Notiz'}): ${place}`;
}

/** Höhe, auf der ein Gegenstand an diesem Punkt des Grundrisses steht: Boden oder Oberseite eines Möbels. */
const surfaceAt = (room: Room, p: Vec2) => round(Math.max(0, ...room.furniture.filter((f) => f.elevation <= 1 && pointInPolygon(p, footprint(f))).map((f) => f.elevation + f.size[2])), 4);

/** Stelle im Grundriss: rastet an Wänden ein, sonst im Raster. ground: auf Boden oder Möbel absetzen statt auf eigener Höhe zu bleiben. */
function snapSpot(room: Room, p: Vec2, grid: number, ground: boolean): MarkerSpot {
  const snap = (v: number) => round(Math.round(v / grid) * grid, 4), height = ground ? surfaceAt(room, p) : 0, near = nearestWall(room, p);
  if (near && near.distance <= SNAP && !height) return { wall: room.walls[near.index].id, offset: Math.min(wallFrame(room, near.index).length, snap(near.offset)), height };
  const at = p.map(snap) as Vec2;
  return { room: room.id, at: inRoom(room, at) ? at : (p.map((v) => round(v, 4)) as Vec2), height };
}

/** Klick in den Grundriss. Auch ein Klick auf die gezeichnete Wand zählt. */
export function spotInPlan(p: Project, point: Vec2, grid: number): MarkerSpot | null {
  const inside = p.rooms.find((r) => pointInPolygon(point, r.points));
  if (inside) return snapSpot(inside, point, grid, true);
  let best: { room: Room; index: number; gap: number } | null = null;
  for (const room of p.rooms)
    room.points.forEach((q, index) => {
      const gap = distanceToSegment(point, q, room.points[(index + 1) % room.points.length]);
      if (gap <= Math.min(WALL_DEPTH, room.walls[index].thickness + 0.05) && (!best || gap < best.gap)) best = { room, index, gap };
    });
  if (!best) return null;
  const { room, index } = best as { room: Room; index: number }, f = wallFrame(room, index), s = dot(sub(point, f.start), f.dir);
  return { wall: room.walls[index].id, offset: Math.min(f.length, Math.max(0, round(Math.round(s / grid) * grid, 4))), height: 0 };
}

/** Neue Lage einer gezogenen Markierung. Auf Boden und Möbeln folgt die Höhe der Fläche, sonst bleibt sie. */
export function dragMarker(room: Room, m: Marker, delta: Vec2, grid: number): Record<string, unknown> {
  const { on } = markerPlace(room, m), ground = on === 'floor' || on === 'furniture' || m.height <= TOUCH;
  const { room: _room, height, ...spot } = { room: '', ...snapSpot(room, add(m.position, delta), grid, ground) };
  return { marker: m.id, ...spot, ...(ground ? { height } : {}) };
}

/** Getroffene Stelle in der 3D-Ansicht. Treffer auf Wand, Leiste, Tür oder Fenster gelten für die Innenfläche der Wand. */
export function spotFromHit(p: Project, hit: { room?: string; wall?: string; furniture?: string }, point: Vec2, height: number): MarkerSpot | null {
  const room = p.rooms.find((r) => r.id === hit.room), index = room && hit.wall ? wallIndex(room, hit.wall) : -1, h = round(Math.max(0, height));
  if (!room) return null;
  if (index >= 0) {
    const f = wallFrame(room, index);
    return { wall: hit.wall!, offset: round(Math.min(f.length, Math.max(0, dot(sub(point, f.start), f.dir)))), height: h };
  }
  return inRoom(room, point) ? { room: room.id, at: point.map((v) => round(v)) as Vec2, height: h } : null;
}

/** Nimmt Markierungen auf einer Wand mit, wenn diese sich verschiebt. */
export function keepMarkers(room: Room, change: () => void) {
  const before = room.markers.map((m) => { const n = nearestWall(room, m.position); return n && n.distance <= TOUCH ? { id: room.walls[n.index].id, frame: wallFrame(room, n.index) } : null; });
  change();
  room.markers.forEach((m, i) => {
    const b = before[i], index = b ? wallIndex(room, b.id) : -1;
    if (b && index >= 0) m.position = add(m.position, mul(b.frame.inward, dot(sub(wallFrame(room, index).start, b.frame.start), b.frame.inward))).map((v) => round(v, 4)) as Vec2;
  });
}

export function markerWarnings(room: Room): string[] {
  return room.markers.filter((m) => !inRoom(room, m.position) || m.height > ceilingHeightAt(room, m.position) + 2 * TOUCH).map((m) => `Markierung "${m.id}" liegt nicht mehr im Raum "${room.id}".`);
}

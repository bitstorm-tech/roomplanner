import type { AssetLookup, FurnitureModel } from './assets.ts';
import type { Furniture, Project, Room, Vec2 } from './model.ts';
import { add, ceilingHeightAt, clipHalfPlane, dot, mul, norm, pointInPolygon, round, segmentsCross, sub, wallFrame, wallHoles } from './geometry.ts';

/** So tief steht die Sockelleiste vor der Wand; Möbel stehen davor. */
export const SKIRTING_DEPTH = 0.014;
/** Bis zu diesem Abstand gilt ein Möbel als an der Wand stehend. */
const NEAR = 0.1;
/** So viel dürfen sich Umrisse überdecken, ohne dass gewarnt wird. */
const SLACK = 0.005;

/** Katalog-ID für halbhohe Vorsprünge, siehe src/models/vorwand.ts. Sie gehören zum Raum und bleiben auch ohne Möbel stehen. */
export const PROJECTION = 'vorwand';

const rad = (deg: number) => (deg * Math.PI) / 180;
export const turn = (deg: number) => round(((deg % 360) + 360) % 360, 2) % 360;

/** Achsen im Grundriss: right = Breite, front = Richtung der Vorderseite. */
export function axes(rotation: number): { right: Vec2; front: Vec2 } {
  const c = Math.cos(rad(rotation)), s = Math.sin(rad(rotation));
  return { right: [c, s], front: [s, -c] };
}

/** Stellfläche in Raumkoordinaten, im Uhrzeigersinn. grow verschiebt die Kanten für Abstandsprüfungen. */
export function footprint(f: Furniture, grow = 0): Vec2[] {
  const { right, front } = axes(f.rotation);
  const at = (a: number, b: number) => add(add(f.position, mul(right, a)), mul(front, b));
  const outline = f.footprint?.points.map(([x, z]) => at(x, z - f.size[1] / 2));
  if (outline && !grow) return outline;
  const w = Math.max(0.001, f.size[0] / 2 + grow), d = Math.max(0.001, f.size[1] / 2 + grow);
  let poly = [at(-w, -d), at(w, -d), at(w, d), at(-w, d)];
  if (!outline) return poly;
  // Das umschließende Rechteck an den versetzten Kanten abschneiden, auch an der schrägen Front.
  for (const [i, a] of outline.entries()) {
    const [dx, dy] = norm(sub(outline[(i + 1) % outline.length], a)), outward: Vec2 = [-dy, dx];
    poly = clipHalfPlane(poly, outward, dot(outward, a) + grow);
  }
  return poly.length >= 3 ? poly : outline;
}

/** Lage an einer Wand: offset vom linken Wandende, distance zwischen Wand und Rückseite. */
export function placeAtWall(room: Room, index: number, size: Furniture['size'], offset: number, distance: number): { position: Vec2; rotation: number } {
  const w = wallFrame(room, index);
  const position = add(add(w.start, mul(w.dir, offset + size[0] / 2)), mul(w.inward, distance + size[1] / 2)).map((v) => round(v, 4)) as Vec2;
  return { position, rotation: turn((Math.atan2(w.inward[0], -w.inward[1]) * 180) / Math.PI) };
}

/** Wand, an der das Möbel mit der Rückseite steht. */
export function wallBehind(room: Room, f: Furniture): { index: number; offset: number; distance: number } | null {
  const { front } = axes(f.rotation), back = add(f.position, mul(front, -f.size[1] / 2));
  let best: { index: number; offset: number; distance: number } | null = null;
  room.points.forEach((_, index) => {
    const w = wallFrame(room, index), rel = sub(back, w.start), distance = dot(rel, w.inward), mid = dot(rel, w.dir);
    if (dot(front, w.inward) < 0.9999 || distance < -NEAR || distance > NEAR || mid < 0 || mid > w.length) return;
    if (!best || Math.abs(distance) < Math.abs(best.distance)) best = { index, offset: round(mid - f.size[0] / 2, 4), distance: round(distance, 4) };
  });
  return best;
}

/** Wechselt Modell, Version oder Werte. Das Möbel bleibt an seiner Wand, auch wenn es tiefer oder schmaler wird. */
export function changeModel(room: Room, f: Furniture, next: FurnitureModel) {
  const behind = wallBehind(room, f);
  Object.assign(f, next);
  if (!next.params) delete f.params;
  if (!next.footprint) delete f.footprint;
  if (behind) Object.assign(f, placeAtWall(room, behind.index, f.size, behind.offset, behind.distance));
}

/** Bringt aufgestellte Möbel auf den aktuellen Stand ihrer Modelldateien. Ohne Änderung kommt dasselbe Projekt zurück. */
export function refreshFurniture(p: Project, assets?: AssetLookup): Project {
  let copy: Project | null = null;
  p.rooms.forEach((r, i) => r.furniture.forEach((f, k) => {
    const next = assets?.current(f);
    if (!next || (next.version === f.version && next.name === f.name && next.size.every((v, c) => v === f.size[c]) && JSON.stringify(next.footprint) === JSON.stringify(f.footprint))) return;
    copy ??= structuredClone(p);
    changeModel(copy.rooms[i], copy.rooms[i].furniture[k], next);
  }));
  return copy ?? p;
}

/** Nimmt Möbel mit, wenn sich die Wand dahinter verschiebt. */
export function keepFurniture(room: Room, change: () => void) {
  const before = room.furniture.map((f) => { const b = wallBehind(room, f); return b && { id: room.walls[b.index].id, frame: wallFrame(room, b.index) }; });
  change();
  room.furniture.forEach((f, i) => {
    const b = before[i], index = b ? room.walls.findIndex((w) => w.id === b.id) : -1;
    if (!b || index < 0) return;
    const d = dot(sub(wallFrame(room, index).start, b.frame.start), b.frame.inward);
    f.position = add(f.position, mul(b.frame.inward, d)).map((v) => round(v, 4)) as Vec2;
  });
}

/** Überdecken sich zwei konvexe Umrisse? */
export function convexOverlap(a: Vec2[], b: Vec2[]): boolean {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const e = norm(sub(poly[(i + 1) % poly.length], poly[i])), n: Vec2 = [e[1], -e[0]];
      const pa = a.map((q) => dot(q, n)), pb = b.map((q) => dot(q, n));
      if (Math.max(...pa) <= Math.min(...pb) + 1e-9 || Math.max(...pb) <= Math.min(...pa) + 1e-9) return false;
    }
  return true;
}

/** Steht an diesem Punkt in dieser Höhe ein Möbel? */
export const furnitureAt = (room: Room, p: Vec2, height: number, margin = 0) =>
  room.furniture.some((f) => height > f.elevation - margin && height < f.elevation + f.size[2] + margin && pointInPolygon(p, footprint(f, margin)));

/** Flächen, die Türen und Durchgänge dieses Raums brauchen: Schwenkbereich und Platz davor. */
function doorZones(p: Project, room: Room): { id: string; bottom: number; top: number; swing: Vec2[][]; access: Vec2[] }[] {
  return room.walls.flatMap((_, i) => {
    const w = wallFrame(room, i), at = (s: number, d: number) => add(add(w.start, mul(w.dir, s)), mul(w.inward, d));
    return wallHoles(p, room, i).filter((h) => h.opening.type !== 'window').map((h) => {
      const o = h.opening, r = o.width / o.leaves, swing: Vec2[][] = [];
      // Aus dem Nachbarraum gesehen sind links und rechts sowie innen und außen vertauscht.
      if (o.type === 'door' && (o.swing === 'in') === h.own) {
        const sector = (s: number, dir: 1 | -1) => [at(s, 0), ...Array.from({ length: 7 }, (_, k) => at(s + dir * r * Math.cos(rad(k * 15)), r * Math.sin(rad(k * 15))))];
        const left = (o.hinge === 'left') === h.own;
        if (o.leaves === 2 || left) swing.push(sector(h.from, 1));
        if (o.leaves === 2 || !left) swing.push(sector(h.to, -1));
      }
      return { id: o.id, bottom: h.bottom, top: h.top, swing, access: [at(h.from, 0), at(h.from, 0.4), at(h.to, 0.4), at(h.to, 0)] };
    });
  });
}

/** Meldet Zusammenstöße mit Wänden, Decke, Türen und anderen Möbeln. */
export function furnitureWarnings(p: Project, room: Room): string[] {
  if (!room.furniture.length) return [];
  const out: string[] = [], doors = doorZones(p, room);
  room.furniture.forEach((f, i) => {
    const print = footprint(f, -SLACK), low = f.elevation + SLACK, high = f.elevation + f.size[2] - SLACK, n = room.points.length;
    const outside = print.some((q) => !pointInPolygon(q, room.points)) || print.some((q, k) => room.points.some((a, j) => segmentsCross(q, print[(k + 1) % print.length], a, room.points[(j + 1) % n])));
    if (outside) out.push(`"${f.id}" ragt in eine Wand oder aus dem Raum "${room.id}" hinaus.`);
    else {
      const free = Math.min(...print.map((q) => ceilingHeightAt(room, q)));
      if (high > free) out.push(`"${f.id}" endet bei ${round(f.elevation + f.size[2])} m, dort ist der Raum nur ${round(free)} m hoch.`);
    }
    for (const d of doors) {
      if (high < d.bottom || low > d.top) continue;
      if (convexOverlap(print, d.access)) out.push(`"${f.id}" versperrt "${d.id}".`);
      else if (d.swing.some((s) => convexOverlap(print, s))) out.push(`"${f.id}" steht im Schwenkbereich von "${d.id}".`);
    }
    for (const g of room.furniture.slice(i + 1))
      if (low < g.elevation + g.size[2] - SLACK && high > g.elevation + SLACK && convexOverlap(print, footprint(g, -SLACK))) out.push(`"${f.id}" und "${g.id}" überschneiden sich in ihren Umrissen.`);
  });
  return out;
}

/** Aufbereitete Angaben für Agenten. */
export function describeFurniture(room: Room, f: Furniture) {
  const b = wallBehind(room, f);
  return { ...f, ...(b ? { atWall: { wall: room.walls[b.index].id, offset: b.offset, distance: b.distance } } : {}) };
}

import type { Project, Room, Vec2, Vec3 } from './model.ts';
import { add, bounds, ceilingHeightAt, dot, interiorPoint, len, mul, norm, pointInPolygon, round, sub, wallFrame, wallTop } from './geometry.ts';
import { furnitureAt } from './furniture.ts';
import { CommandError, getRoom, getWall } from './commands.ts';

/** Kameraangabe eines Agenten oder der Oberfläche. */
export interface ViewSpec {
  view: 'overview' | 'room' | 'wall' | 'top' | 'custom';
  room?: string;
  wall?: string;
  /** room: Ecke, in der die Kamera steht (0 = erste Ecke). Ohne Angabe die beste. */
  corner?: number;
  /** overview: Blickrichtung in Grad, aus der auf das Modell geschaut wird. */
  azimuth?: number;
  position?: Vec3;
  target?: Vec3;
  fov?: number;
  /** Seitenverhältnis Breite zu Höhe, damit auch schmale Bilder alles Wichtige zeigen. */
  aspect?: number;
}

export interface CameraPose {
  position: Vec3;
  target: Vec3;
  /** Oben im Bild, wenn die Kamera geneigt gehalten wird. Sonst senkrecht nach oben. */
  up?: Vec3;
  /** Senkrechter Bildwinkel in Grad. */
  fov: number;
  inside: boolean;
}

/** Freie Strecke von p in Richtung d bis zur nächsten Wand. */
function castRay(room: Room, p: Vec2, d: Vec2): number {
  let best = Infinity;
  room.points.forEach((_, i) => {
    const f = wallFrame(room, i), den = dot(d, f.inward);
    if (Math.abs(den) < 1e-6) return;
    const t = -dot(sub(p, f.start), f.inward) / den;
    if (t < 1e-4 || t >= best) return;
    const s = dot(sub(add(p, mul(d, t)), f.start), f.dir);
    if (s >= -1e-4 && s <= f.length + 1e-4) best = t;
  });
  return best;
}

/** Augenhöhe eines stehenden Erwachsenen über dem Boden, unabhängig von der Raumhöhe. */
const EYE = 1.7;
/** Abstand der Kamera zur Decke, damit sie unter Dachschrägen nicht durch das Dach schaut. */
const HEADROOM = 0.2;
/** Abstand der Kamera zu Möbeln. */
const CLEARANCE = 0.15;

function cornerView(p: Project, room: Room, corner?: number): CameraPose {
  const n = room.points.length, center = interiorPoint(room.points);
  const candidates = corner === undefined ? room.points.map((_, i) => i) : [((corner % n) + n) % n];
  // Nur wo die Decke selbst zu niedrig zum Stehen ist, duckt sich die Kamera.
  const eyeAt = (pos: Vec2) => Math.min(EYE, ceilingHeightAt(room, pos) - HEADROOM), eye = Math.min(EYE, room.height - HEADROOM);
  let best: { pos: Vec2; dir: Vec2; score: number; eye: number } | null = null;
  for (const i of candidates) {
    const a = wallFrame(room, (i - 1 + n) % n), b = wallFrame(room, i);
    const convex = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0] < 0;
    if (!convex && corner === undefined) continue;
    const bis = norm(add(a.inward, b.inward));
    let pos = add(room.points[i], mul(bis, 0.45));
    if (!pointInPolygon(pos, room.points)) continue;
    const dir = norm(sub(center, pos)), reach = len(sub(center, pos));
    // Unter einer Schräge oder in einem Möbel so weit in den Raum rücken, bis die Kamera Platz hat.
    let step = 0;
    while (step < reach && (eyeAt(pos) < eye || furnitureAt(room, pos, eye, CLEARANCE))) { pos = add(pos, mul(dir, 0.05)); step += 0.05; }
    // Bevorzugt weite Sicht und Fenster im Bild, aber nicht frontal ins Gegenlicht.
    let score = Math.min(castRay(room, pos, dir), 12);
    // Ein hohes Möbel vor der Kamera verstellt den Blick.
    for (let d = 0.1; d < score; d += 0.1) if (furnitureAt(room, add(pos, mul(dir, d)), eye)) score = d;
    for (const o of room.openings) {
      const f = wallFrame(room, room.walls.findIndex((w) => w.id === o.wall));
      const m = add(f.start, mul(f.dir, o.offset + o.width / 2)), v = sub(m, pos);
      const facing = dot(norm(v), dir);
      if (facing > 0.75 && len(v) > 1) score += o.type === 'window' ? 1.5 : 0.6;
    }
    // Ecken, in denen man aufrecht steht, gehen vor.
    const z = eyeAt(pos);
    if (!best || z > best.eye || (z === best.eye && score > best.score)) best = { pos, dir, score, eye: z };
  }
  const pick = best ?? { pos: center, dir: [0, 1] as Vec2, score: 0, eye: eyeAt(center) };
  const t = add(pick.pos, mul(pick.dir, 3));
  return { position: [...pick.pos, pick.eye], target: [...t, pick.eye - 0.2], fov: 62, inside: true };
}

export function resolveView(p: Project, spec: ViewSpec): CameraPose {
  if (!p.rooms.length && spec.view !== 'custom') throw new CommandError('no_rooms', 'Es gibt noch keinen Raum zum Darstellen.', 'Zuerst create_room aufrufen.');
  const clean = (c: CameraPose): CameraPose => ({ ...c, position: c.position.map((v) => round(v)) as Vec3, target: c.target.map((v) => round(v)) as Vec3, fov: spec.fov ?? c.fov });
  const aspect = spec.aspect ?? 1.6;
  switch (spec.view) {
    case 'custom': {
      if (!spec.position || !spec.target) throw new CommandError('camera_incomplete', 'view "custom" braucht position und target als [x, y, z].');
      const inside = p.rooms.some((r) => pointInPolygon([spec.position![0], spec.position![1]], r.points) && spec.position![2] < ceilingHeightAt(r, [spec.position![0], spec.position![1]]));
      return clean({ position: spec.position, target: spec.target, fov: spec.fov ?? 55, inside });
    }
    case 'room': {
      const c = cornerView(p, spec.room ? getRoom(p, spec.room) : p.rooms[0], spec.corner);
      // Im Hochformat den Blickwinkel aufweiten, aber nur so weit, dass nichts verzerrt wirkt.
      const wide = (2 * Math.atan(Math.tan(Math.PI / 6) / aspect) * 180) / Math.PI;
      return clean({ ...c, fov: Math.min(78, Math.max(c.fov, wide)) });
    }
    case 'wall': {
      if (!spec.wall) throw new CommandError('wall_required', 'view "wall" braucht die Angabe wall.');
      const { room, index } = getWall(p, spec.wall), f = wallFrame(room, index);
      const mid = add(f.start, mul(f.dir, f.length / 2));
      const depth = castRay(room, add(mid, mul(f.inward, 0.01)), f.inward);
      const h = Math.max(...wallTop(room, index).map((t) => t[1]));
      let back = Math.max(0.4, Math.min(depth - 0.15, 6));
      while (back > 0.6 && (ceilingHeightAt(room, add(mid, mul(f.inward, back))) < h * 0.5 + HEADROOM || furnitureAt(room, add(mid, mul(f.inward, back)), h * 0.5, CLEARANCE))) back -= 0.05;
      const fov = Math.min(85, (2 * Math.atan(Math.max(h / 2, f.length / 3.2) / back) * 180) / Math.PI + 8);
      return clean({ position: [...add(mid, mul(f.inward, back)), h * 0.5], target: [...mid, h * 0.5], fov, inside: true });
    }
    default: {
      const rooms = spec.room ? [getRoom(p, spec.room)] : p.rooms;
      const b = bounds(rooms.flatMap((r) => r.points)), h = Math.max(...rooms.map((r) => r.height));
      const c: Vec2 = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2], size = Math.hypot(b.maxX - b.minX, b.maxY - b.minY, h) * Math.max(1, 1.45 / aspect);
      if (spec.view === 'top') return clean({ position: [c[0], c[1] - 0.01, h + size * 1.5], target: [...c, 0], fov: 35, inside: false });
      const az = ((spec.azimuth ?? 205) * Math.PI) / 180, el = (48 * Math.PI) / 180, d = size * 1.75;
      return clean({ position: [c[0] + Math.sin(az) * Math.cos(el) * d, c[1] + Math.cos(az) * Math.cos(el) * d, h / 2 + Math.sin(el) * d], target: [...c, h * 0.35], fov: 35, inside: false });
    }
  }
}


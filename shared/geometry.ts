import type { Opening, Project, Room, Vec2, Wall } from './model.ts';

export const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const mul = (a: Vec2, k: number): Vec2 => [a[0] * k, a[1] * k];
export const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
export const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
export const len = (a: Vec2) => Math.hypot(a[0], a[1]);
export const norm = (a: Vec2): Vec2 => mul(a, 1 / (len(a) || 1));
export const round = (v: number, d = 3) => {
  const r = Math.round(v * 10 ** d) / 10 ** d;
  return r === 0 ? 0 : r;
};
export const EPS = 1e-6;
/** Bis zu diesem Abstand gelten zwei parallele Innenflächen als eine gemeinsame Wand. */
export const MAX_SHARED_GAP = 0.6;

/** Ganze Steine im 25-cm-Richtmaß, gleichmäßig auf die lichte Öffnung verteilt. */
export function glassBlockGrid(o: Pick<Opening, 'width' | 'height'>) {
  const columns = Math.max(1, Math.round(o.width / 0.25)), rows = Math.max(1, Math.round(o.height / 0.25));
  return { columns, rows, pitchX: o.width / columns, pitchY: o.height / rows };
}

/** Vorzeichenbehaftete Fläche, positiv bei Lauf gegen den Uhrzeigersinn. */
export function signedArea(p: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) a += cross(p[i], p[(i + 1) % p.length]);
  return a / 2;
}

export function centroid(p: Vec2[]): Vec2 {
  const a = signedArea(p);
  if (Math.abs(a) < EPS) return mul(p.reduce(add, [0, 0]), 1 / p.length);
  let x = 0, y = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length], c = cross(p[i], q);
    x += (p[i][0] + q[0]) * c;
    y += (p[i][1] + q[1]) * c;
  }
  return [x / (6 * a), y / (6 * a)];
}

export function bounds(points: Vec2[]) {
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

export function pointInPolygon(p: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const o = (p: Vec2, q: Vec2, r: Vec2) => {
    const v = cross(sub(q, p), sub(r, p));
    return Math.abs(v) < 1e-7 ? 0 : Math.sign(v);
  };
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export function selfIntersects(p: Vec2[]): boolean {
  const n = p.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const adjacent = j === i + 1 || (i === 0 && j === n - 1);
      if (!adjacent && segmentsCross(p[i], p[(i + 1) % n], p[j], p[(j + 1) % n])) return true;
      if (!adjacent && distanceToSegment(p[j], p[i], p[(i + 1) % n]) < 1e-4) return true;
    }
  return false;
}

export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  return len(sub(p, add(a, mul(ab, t))));
}

/** Überschneiden sich zwei Innenflächen wirklich (Berührung zählt nicht)? */
export function polygonsOverlap(a: Vec2[], b: Vec2[]): boolean {
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  const strictlyInside = (p: Vec2, poly: Vec2[]) =>
    pointInPolygon(p, poly) && poly.every((q, i) => distanceToSegment(p, q, poly[(i + 1) % poly.length]) > 1e-4);
  const probes = (poly: Vec2[]) => [...poly, ...poly.map((q, i) => mul(add(q, poly[(i + 1) % poly.length]), 0.5)), interiorPoint(poly)];
  return probes(a).some((p) => strictlyInside(p, b)) || probes(b).some((p) => strictlyInside(p, a));
}

/** Punkt mit möglichst großem Abstand zu allen Wänden. */
export function interiorPoint(poly: Vec2[]): Vec2 {
  const b = bounds(poly);
  let best: Vec2 = centroid(poly), bestD = -1;
  const N = 24;
  for (let i = 1; i < N; i++)
    for (let j = 1; j < N; j++) {
      const p: Vec2 = [b.minX + ((b.maxX - b.minX) * i) / N, b.minY + ((b.maxY - b.minY) * j) / N];
      if (!pointInPolygon(p, poly)) continue;
      const d = Math.min(...poly.map((q, k) => distanceToSegment(p, q, poly[(k + 1) % poly.length])));
      if (d > bestD + 1e-9) { bestD = d; best = p; }
    }
  return best;
}

export interface WallFrame {
  start: Vec2;
  end: Vec2;
  /** Richtung von links nach rechts, von innen auf die Wand gesehen. */
  dir: Vec2;
  /** Zeigt in den Raum. */
  inward: Vec2;
  length: number;
}

export function wallFrame(room: Room, index: number): WallFrame {
  const start = room.points[index], end = room.points[(index + 1) % room.points.length];
  const d = sub(end, start), length = len(d), dir = norm(d);
  return { start, end, dir, inward: [dir[1], -dir[0]], length };
}

export const wallIndex = (room: Room, wallId: string) => room.walls.findIndex((w) => w.id === wallId);

const COMPASS = ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'];
/** Himmelsrichtung, auf der die Wand liegt (Blick aus dem Raum heraus). */
export function wallFacing(room: Room, index: number, north: number): string {
  const { inward } = wallFrame(room, index);
  const deg = (Math.atan2(-inward[0], -inward[1]) * 180) / Math.PI + north;
  return COMPASS[((Math.round(deg / 45) % 8) + 8) % 8];
}

/** Lichte Raumhöhe an einem Punkt, unter Berücksichtigung aller Dachschrägen. */
export function ceilingHeightAt(room: Room, p: Vec2): number {
  let h = room.height;
  for (const s of room.slopes) {
    const i = wallIndex(room, s.wall);
    if (i < 0) continue;
    const f = wallFrame(room, i);
    h = Math.min(h, s.kneeHeight + Math.tan((s.angle * Math.PI) / 180) * dot(sub(p, f.start), f.inward));
  }
  return h;
}

/** Oberkante der Wand als Linienzug [s, Höhe], s = Abstand vom linken Wandende. depth misst sie so weit vor der Wand. */
export function wallTop(room: Room, index: number, depth = 0): [number, number][] {
  const f = wallFrame(room, index), start = add(f.start, mul(f.inward, depth));
  const planes: [number, number][] = [[room.height, 0]];
  for (const s of room.slopes) {
    const i = wallIndex(room, s.wall);
    if (i < 0) continue;
    const g = wallFrame(room, i), k = Math.tan((s.angle * Math.PI) / 180);
    planes.push([s.kneeHeight + k * dot(sub(start, g.start), g.inward), k * dot(f.dir, g.inward)]);
  }
  const at = (s: number) => Math.min(...planes.map(([a, b]) => a + b * s));
  const cuts = [0, f.length];
  for (let i = 0; i < planes.length; i++)
    for (let j = i + 1; j < planes.length; j++) {
      const s = (planes[j][0] - planes[i][0]) / (planes[i][1] - planes[j][1]);
      if (Number.isFinite(s) && s > EPS && s < f.length - EPS && Math.abs(planes[i][0] + planes[i][1] * s - at(s)) < 1e-6) cuts.push(s);
    }
  return [...new Set(cuts.sort((a, b) => a - b))].map((s) => [s, at(s)]);
}

export function heightOnTop(top: [number, number][], s: number): number {
  if (s <= top[0][0]) return top[0][1];
  for (let i = 1; i < top.length; i++)
    if (s <= top[i][0]) {
      const [s0, h0] = top[i - 1], [s1, h1] = top[i];
      return h0 + ((h1 - h0) * (s - s0)) / (s1 - s0 || 1);
    }
  return top[top.length - 1][1];
}

/** Oberkante eines Belags, der höchstens bis height reicht und unter Schrägen an der Decke endet. */
export function capTop(top: [number, number][], height: number): [number, number][] {
  const out: [number, number][] = [];
  top.forEach(([s, h], i) => {
    if (i) {
      const [s0, h0] = top[i - 1];
      if ((h0 - height) * (h - height) < -1e-12) out.push([s0 + ((s - s0) * (height - h0)) / (h - h0), height]);
    }
    out.push([s, Math.min(h, height)]);
  });
  return out;
}

export interface Neighbor {
  room: Room;
  wall: Wall;
  index: number;
  gap: number;
  /** Gemeinsamer Bereich in Koordinaten der eigenen Wand. */
  from: number;
  to: number;
}

/** Wände anderer Räume, die dieser Wand unmittelbar gegenüberliegen. */
export function neighborsOf(project: Project, room: Room, index: number): Neighbor[] {
  const f = wallFrame(room, index), out: Neighbor[] = [];
  for (const other of project.rooms) {
    if (other.id === room.id) continue;
    other.walls.forEach((wall, j) => {
      const g = wallFrame(other, j);
      if (dot(f.dir, g.dir) > -0.9995) return;
      const gap = -dot(sub(g.start, f.start), f.inward);
      if (gap < -1e-4 || gap > MAX_SHARED_GAP) return;
      const from = Math.max(0, dot(sub(g.end, f.start), f.dir));
      const to = Math.min(f.length, dot(sub(g.start, f.start), f.dir));
      if (to - from > 0.02) out.push({ room: other, wall, index: j, gap: Math.max(0, gap), from, to });
    });
  }
  return out;
}

/** Dicke, die dieser Raum zur Wand beiträgt: bei Nachbarräumen die halbe Zwischenwand. */
export function effectiveThickness(project: Project, room: Room, index: number): number {
  const gaps = neighborsOf(project, room, index).map((n) => n.gap / 2);
  // Zusammen füllen beide Räume den Zwischenraum immer vollständig aus.
  return Math.max(0.005, gaps.length ? Math.min(...gaps) : room.walls[index].thickness);
}

/** Äußere Eckpunkte jeder Wand mit Gehrung. */
export function outerCorners(project: Project, room: Room): { start: Vec2; end: Vec2; thickness: number }[] {
  const n = room.points.length;
  const frames = room.points.map((_, i) => wallFrame(room, i));
  const t = frames.map((_, i) => effectiveThickness(project, room, i));
  const corner = (i: number): { prev: Vec2; next: Vec2 } => {
    const a = frames[(i - 1 + n) % n], b = frames[i], ta = t[(i - 1 + n) % n], tb = t[i], p = room.points[i];
    const pa = add(p, mul(a.inward, -ta)), pb = add(p, mul(b.inward, -tb));
    const c = cross(a.dir, b.dir);
    if (Math.abs(c) < 0.05) return { prev: pa, next: pb };
    const q = add(pa, mul(a.dir, cross(sub(pb, pa), b.dir) / c));
    if (len(sub(q, p)) > 4 * Math.max(ta, tb)) return { prev: pa, next: pb };
    return { prev: q, next: q };
  };
  const corners = room.points.map((_, i) => corner(i));
  return frames.map((_, i) => ({ start: corners[i].next, end: corners[(i + 1) % n].prev, thickness: t[i] }));
}

export interface WallHole {
  opening: Opening;
  room: Room;
  /** false = die Öffnung gehört dem Nachbarraum und wird hier nur ausgespart. */
  own: boolean;
  from: number;
  to: number;
  bottom: number;
  top: number;
  /** Gesamte Tiefe der Laibung bis zur anderen Wandseite. */
  depth: number;
  /** Liegt dahinter ein Nachbarraum? */
  interior: boolean;
}

/** Alle Aussparungen einer Wand, auch die aus angrenzenden Räumen. */
export function wallHoles(project: Project, room: Room, index: number): WallHole[] {
  const f = wallFrame(room, index), wall = room.walls[index];
  const t = effectiveThickness(project, room, index), neighbors = neighborsOf(project, room, index), holes: WallHole[] = [];
  for (const o of room.openings) {
    if (o.wall !== wall.id) continue;
    const n = neighbors.find((x) => o.offset < x.to - 0.01 && o.offset + o.width > x.from + 0.01);
    holes.push({ opening: o, room, own: true, from: o.offset, to: o.offset + o.width, bottom: o.sill, top: o.sill + o.height, depth: n ? n.gap : t, interior: !!n });
  }
  for (const n of neighbors) {
    const g = wallFrame(n.room, n.index);
    for (const o of n.room.openings) {
      if (o.wall !== n.wall.id) continue;
      const right = dot(sub(add(g.start, mul(g.dir, o.offset)), f.start), f.dir), left = right - o.width;
      if (right < 0.01 || left > f.length - 0.01) continue;
      holes.push({ opening: o, room: n.room, own: false, from: Math.max(0, left), to: Math.min(f.length, right), bottom: o.sill, top: o.sill + o.height, depth: n.gap, interior: true });
    }
  }
  return holes.sort((a, b) => a.from - b.from);
}

/** Schneidet ein Polygon an der Halbebene n·p <= d ab. */
export function clipHalfPlane(poly: Vec2[], n: Vec2, d: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], da = dot(n, a) - d, db = dot(n, b) - d;
    if (da <= EPS) out.push(a);
    if ((da < -EPS && db > EPS) || (da > EPS && db < -EPS)) out.push(add(a, mul(sub(b, a), da / (da - db))));
  }
  return out;
}

/** Zerlegt die Decke in ebene Teilflächen (flacher Teil plus Schrägen). */
export function ceilingPieces(room: Room): { polygon: Vec2[]; slope: boolean }[] {
  const planes: { a: number; g: Vec2 }[] = [{ a: room.height, g: [0, 0] }];
  for (const s of room.slopes) {
    const i = wallIndex(room, s.wall);
    if (i < 0) continue;
    const f = wallFrame(room, i), k = Math.tan((s.angle * Math.PI) / 180), g = mul(f.inward, k);
    planes.push({ a: s.kneeHeight - dot(g, f.start), g });
  }
  return planes
    .map((p, i) => {
      let poly = room.points;
      planes.forEach((q, j) => {
        if (i !== j && poly.length) poly = clipHalfPlane(poly, sub(p.g, q.g), q.a - p.a);
      });
      return { polygon: poly, slope: i > 0 };
    })
    .filter((p) => p.polygon.length > 2 && Math.abs(signedArea(p.polygon)) > 1e-4);
}

/** Sonnenstand. azimuth in Grad ab Norden im Uhrzeigersinn, elevation über dem Horizont. */
export function sunPosition(latitude: number, month: number, day: number, hour: number) {
  const rad = Math.PI / 180;
  const n = Math.round(30.44 * (month - 1) + day);
  const decl = 23.45 * rad * Math.sin((2 * Math.PI * (284 + n)) / 365);
  const h = (hour - 12) * 15 * rad, lat = latitude * rad;
  const sinEl = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(h);
  const az = Math.atan2(-Math.cos(decl) * Math.sin(h), Math.sin(decl) * Math.cos(lat) - Math.cos(decl) * Math.sin(lat) * Math.cos(h));
  return { azimuth: (az / rad + 360) % 360, elevation: Math.asin(sinEl) / rad };
}

/** Freie Wandabschnitte zwischen den Öffnungen. */
export function freeSegments(length: number, holes: { from: number; to: number }[]): [number, number][] {
  const out: [number, number][] = [];
  let s = 0;
  for (const h of [...holes].sort((a, b) => a.from - b.from)) {
    if (h.from - s > 0.01) out.push([round(s), round(h.from)]);
    s = Math.max(s, h.to);
  }
  if (length - s > 0.01) out.push([round(s), round(length)]);
  return out;
}

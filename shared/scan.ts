import type { Opening, Photo, PhotoCamera, Project, Room, Vec2, Vec3 } from './model.ts';
import { add, bounds, cross, distanceToSegment, dot, len, mul, neighborsOf, norm, polygonsOverlap, round, signedArea, sub, wallFrame, wallHoles, type WallHole } from './geometry.ts';

/** Inhalt einer Datei der iPhone-App "Raumscan", siehe import_scan. */
export interface Scan {
  name: string;
  height: number;
  /** Innenecken im Uhrzeigersinn. */
  corners: Vec2[];
  walls: { scanned: number; measured?: number }[];
  openings: (Pick<Opening, 'type' | 'offset' | 'width' | 'height' | 'sill'> & { wall: number })[];
  /** Vorsprünge, die nicht bis zur Decke reichen, z. B. eine Vorwand mit Spülkasten. */
  projections?: { wall: number; offset: number; width: number; depth: number; height: number }[];
  /** surfaces nennt hier "wall1" oder "opening1", gezählt ab 1. */
  photos?: Photo[];
}

/** Mehrere Räume aus einer durchgehenden Aufnahme, siehe import_home. */
export interface HomeScan {
  format: 'raumplaner-wohnung';
  name: string;
  /** Ecken aus scan um angle (Bogenmaß) drehen und um at verschieben, dann liegen alle im selben Grundriss. floor ist die Höhe des Fußbodens. */
  rooms: { at: Vec2; angle: number; floor: number; scan: Scan }[];
}
export const isHome = (s: Scan | HomeScan): s is HomeScan => 'rooms' in s;
/** Höchstzahl der Räume einer Wohnung. */
export const HOME_LIMIT = 60;

/** Dateiname eines Fotos: Anfang der Prüfsumme seines Inhalts. */
export const PHOTO_FILE = /^[0-9a-f]{24}\.jpg$/;
/** Höchstzahl der Fotos eines Scans. Die App wählt 24 aus, dazu kommen von Hand hinzugefügte. */
export const PHOTO_LIMIT = 500;

/** Bildgröße und Brennweite eines echten Fotos. Aus ihnen folgt die Größe berechneter Vergleichsbilder. */
export function validCamera({ size, focal }: Pick<PhotoCamera, 'size' | 'focal'>): boolean {
  return size.every((v) => Number.isInteger(v) && v >= 16 && v <= 20_000) && Math.max(...size) <= 4 * Math.min(...size) && focal.every((v) => v >= 1 && v <= 1e6);
}

export interface ScanFit {
  /** Ecken des Scans an ihrem Platz im Projekt, in der Reihenfolge der Datei. */
  points: Vec2[];
  /** Je neuer Wand die bisherige, die ihr entspricht. */
  from: (number | null)[];
}

const edge = (p: Vec2[], i: number) => {
  const a = p[i], b = p[(i + 1) % p.length], dir = norm(sub(b, a));
  return { a, b, dir, inward: [dir[1], -dir[0]] as Vec2, length: len(sub(b, a)), mid: mul(add(a, b), 0.5) };
};
const rotate = ([x, y]: Vec2, r: number): Vec2 => [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];

/** Dreht eine Kamera um angle (Bogenmaß) und setzt sie mit move an ihren neuen Platz im Grundriss. */
export function moveCamera(c: PhotoCamera, angle: number, move: (p: Vec2) => Vec2): PhotoCamera {
  const spin = ([x, y, z]: Vec3): Vec3 => { const [a, b] = rotate([x, y], angle); return [round(a, 5), round(b, 5), z]; }, [x, y] = move([c.position[0], c.position[1]]);
  return { ...c, position: [round(x, 4), round(y, 4), c.position[2]], right: spin(c.right), down: spin(c.down) };
}

/** Legt Kameras aus der Scan-Datei in den Grundriss. points sind die Ecken des Scans an ihrem Platz, in gleicher Reihenfolge. */
export function placeCamera(corners: Vec2[], points: Vec2[]): (c: PhotoCamera) => PhotoCamera {
  const middle = (p: Vec2[]) => mul(p.reduce((s, q) => add(s, q), [0, 0] as Vec2), 1 / p.length), from = middle(corners), to = middle(points);
  let s = 0, c = 0;
  corners.forEach((p, i) => { const a = sub(p, from), b = sub(points[i], to); s += cross(a, b); c += dot(a, b); });
  const angle = Math.atan2(s, c);
  return (camera) => moveCamera(camera, angle, (p) => add(rotate(sub(p, from), angle), to));
}

/** Hauptrichtung der Wände, bis auf Vierteldrehungen. */
function heading(p: Vec2[]): number {
  let s = 0, c = 0;
  p.forEach((_, i) => { const e = edge(p, i), a = 4 * Math.atan2(e.dir[1], e.dir[0]); s += e.length * Math.sin(a); c += e.length * Math.cos(a); });
  return Math.atan2(s, c) / 4;
}

/** Mittlerer Abstand zweier Umrisse. */
function mismatch(a: Vec2[], b: Vec2[]): number {
  const one = (p: Vec2[], q: Vec2[]) => {
    const samples = p.flatMap((v, i) => [0, 0.25, 0.5, 0.75].map((t) => add(v, mul(sub(p[(i + 1) % p.length], v), t))));
    return samples.reduce((sum, v) => sum + Math.min(...q.map((w, i) => distanceToSegment(v, w, q[(i + 1) % q.length]))), 0) / samples.length;
  };
  return one(a, b) + one(b, a);
}

/** Ordnet jeder neuen Wand höchstens eine alte zu, die gleich ausgerichtet ist und fast an derselben Stelle liegt. */
function matchWalls(points: Vec2[], old: Vec2[]): (number | null)[] {
  const pairs: { i: number; j: number; cost: number }[] = [];
  points.forEach((_, i) => old.forEach((_, j) => {
    const a = edge(points, i), b = edge(old, j), rel = sub(a.mid, b.mid), aside = Math.abs(dot(rel, b.inward)), along = Math.abs(dot(rel, b.dir));
    if (dot(a.dir, b.dir) < 0.94 || aside > 0.8 || along >= (a.length + b.length) / 2) return;
    pairs.push({ i, j, cost: aside + along / 2 });
  }));
  const from: (number | null)[] = points.map(() => null), used = new Set<number>();
  for (const { i, j } of pairs.sort((x, y) => x.cost - y.cost)) if (from[i] === null && !used.has(j)) { from[i] = j; used.add(j); }
  return from;
}

/** Rückt den Umriss an seinen Platz. Gemeinsame Wände bleiben genau liegen, Abweichungen gehen zu den übrigen Seiten. */
function settle(points: Vec2[], old: Vec2[], shared: boolean[]): Vec2[] {
  let p = points;
  for (let round = 0; round < 3; round++) {
    const pairs = matchWalls(p, old).flatMap((j, i) => (j === null ? [] : [{ i, j }]));
    if (!pairs.length) return p;
    const lead = pairs.filter((x) => shared[x.j]).sort((x, y) => edge(old, y.j).length - edge(old, x.j).length)[0];
    if (lead) {
      const a = edge(p, lead.i).dir, b = edge(old, lead.j).dir, r = Math.atan2(cross(a, b), dot(a, b));
      p = p.map((q) => rotate(q, r));
    }
    // Verschiebung mit den kleinsten gewichteten Abständen quer zu den Wänden.
    let xx = 1e-9, xy = 0, yy = 1e-9, bx = 0, by = 0;
    for (const { i, j } of pairs) {
      const o = edge(old, j), n = o.inward, w = (shared[j] ? 1e6 : 1) * o.length, d = dot(sub(o.mid, edge(p, i).mid), n);
      xx += w * n[0] * n[0]; xy += w * n[0] * n[1]; yy += w * n[1] * n[1]; bx += w * n[0] * d; by += w * n[1] * d;
    }
    const det = xx * yy - xy * xy;
    if (Math.abs(det) < 1e-12) return p;
    const t: Vec2 = [(yy * bx - xy * by) / det, (xx * by - xy * bx) / det];
    p = p.map((q) => add(q, t));
  }
  return p;
}

export interface PlacedOpening { opening: Scan['openings'][number]; index: number; center: Vec2; inward: Vec2 }
export interface PlacedHole { hole: WallHole; index: number; center: Vec2; inward: Vec2 }

/** Mitten der gescannten Öffnungen, wenn der Umriss auf points liegt. */
export const placeOpenings = (scan: Scan, points: Vec2[]): PlacedOpening[] =>
  scan.openings.map((opening) => {
    const index = opening.wall - 1, e = edge(points, index);
    return { opening, index, center: add(e.a, mul(e.dir, opening.offset + opening.width / 2)), inward: e.inward };
  });

/** Alle Öffnungen, die man in diesem Raum sieht, auch die eines Nachbarraums in einer gemeinsamen Wand. */
export const placeHoles = (p: Project, room: Room): PlacedHole[] =>
  room.walls.flatMap((_, index) => {
    const f = wallFrame(room, index);
    return wallHoles(p, room, index).map((hole) => ({ hole, index, center: add(f.start, mul(f.dir, (hole.from + hole.to) / 2)), inward: f.inward }));
  });

/** Findet zusammengehörige Öffnungen. Eine offene Tür hält der Scan manchmal für einen Durchgang. */
export function matchOpenings(fresh: PlacedOpening[], old: PlacedHole[]): Map<PlacedOpening, PlacedHole> {
  const pairs = fresh.flatMap((a) => old.flatMap((b) => {
    const d = len(sub(a.center, b.center));
    return (a.opening.type === 'window') === (b.hole.opening.type === 'window') && dot(a.inward, b.inward) > 0.9 && d < 0.75 ? [{ a, b, d }] : [];
  }));
  const found = new Map<PlacedOpening, PlacedHole>(), used = new Set<PlacedHole>();
  for (const { a, b } of pairs.sort((x, y) => x.d - y.d)) if (!found.has(a) && !used.has(b)) { found.set(a, b); used.add(b); }
  return found;
}

/**
 * Sucht die Lage, in der ein Scan einen vorhandenen Raum ersetzt: Umriss, Türen und Fenster sollen möglichst gut passen.
 * turn dreht um weitere Vierteldrehungen gegen den Uhrzeigersinn, falls die gefundene Lage falsch ist.
 */
export function fitScan(p: Project, room: Room, scan: Scan, turn = 0): ScanFit {
  const old = room.points, shared = room.walls.map((_, i) => neighborsOf(p, room, i).length > 0), holes = placeHoles(p, room), base = heading(old) - heading(scan.corners);
  const options = [0, 1, 2, 3].map((k) => {
    const turned = scan.corners.map((q) => rotate(q, base + (k * Math.PI) / 2));
    let best = turned, least = Infinity;
    for (const a of turned)
      for (const b of old) {
        const moved = turned.map((q) => add(q, sub(b, a))), m = mismatch(moved, old);
        if (m < least) { least = m; best = moved; }
      }
    const points = settle(best, old, shared), fresh = placeOpenings(scan, points), found = matchOpenings(fresh, holes);
    // Nicht wiedergefundene Öffnungen sprechen gegen eine Lage, entscheiden aber nur bei ähnlicher Form.
    const lost = fresh.length + holes.length - 2 * found.size, off = [...found].reduce((s, [a, b]) => s + len(sub(a.center, b.center)), 0);
    return { points, score: mismatch(points, old) + (0.4 * (lost * 0.75 + off)) / Math.max(1, fresh.length + holes.length) };
  });
  const first = options.reduce((b, o, i) => (o.score < options[b].score ? i : b), 0);
  const points = options[(first + turn) % 4].points.map((q) => q.map((v) => round(v, 4)) as Vec2);
  return { points, from: matchWalls(points, old) };
}

/** Dünner ist keine Zwischenwand. Liegen Räume näher aneinander, hat sich der Scan verschätzt. */
const MIN_WALL = 0.06;
/** Ab diesem Höhenunterschied des Bodens gehört ein Raum zu einer anderen Etage. */
const STOREY = 1.2;

export interface HomeLayout {
  /** Ecken je Raum in der Reihenfolge des Scans. */
  points: Vec2[][];
  notes: string[];
}

/** Stellt die Räume einer Wohnung gerade und nebeneinander. Etagen und Räume, die nicht passen, stehen rechts daneben. */
export function layoutHome(home: HomeScan): HomeLayout {
  const { rooms } = home, notes: string[] = [], name = (i: number) => `"${rooms[i].scan.name}"`;
  const middle = (p: Vec2[]) => mul(p.reduce((s, q) => add(s, q), [0, 0] as Vec2), 1 / p.length);

  // Große Räume geben die gemeinsame Richtung vor. Kleine Schräglagen sind Fehler des Scans, größere echt.
  const quarter = Math.PI / 2, aside = (angle: number) => angle - Math.round(angle / quarter) * quarter;
  let common = 0;
  for (let pass = 0; pass < 6; pass++) {
    let s = 0, c = 0;
    for (const r of rooms) {
      // Wirklich schräge Räume zählen nicht mit, sonst verdrehen sie die übrigen.
      if (pass && Math.abs(aside(r.angle - common)) > (8 * Math.PI) / 180) continue;
      const w = Math.abs(signedArea(r.scan.corners));
      s += w * Math.sin(4 * r.angle); c += w * Math.cos(4 * r.angle);
    }
    if (Math.hypot(s, c) > 1e-9) common = Math.atan2(s, c) / 4;
  }
  const points = rooms.map((r, i) => {
    const angle = r.angle - common, straight = angle - aside(angle), off = Math.abs(aside(angle)), kept = off < (4 * Math.PI) / 180 ? straight : angle;
    if (kept !== straight) notes.push(`${name(i)} steht im Scan um ${round((off * 180) / Math.PI, 0)}° schräg zu den übrigen Räumen und bleibt so.`);
    const center = rotate(add(rotate(middle(r.scan.corners), r.angle), r.at), -common), from = middle(r.scan.corners);
    return r.scan.corners.map((p) => add(rotate(sub(p, from), kept), center));
  });

  // Etagen: Räume, deren Böden auf ähnlicher Höhe liegen.
  const storeys: number[][] = [];
  for (const i of rooms.map((_, k) => k).sort((a, b) => rooms[a].floor - rooms[b].floor)) {
    const last = storeys.at(-1);
    if (last && rooms[i].floor - rooms[last.at(-1)!].floor < STOREY) last.push(i); else storeys.push([i]);
  }
  storeys.sort((a, b) => b.length - a.length);
  const shift = (i: number, d: Vec2) => { points[i] = points[i].map((p) => add(p, d)); };

  const levels: number[][] = [], beside: number[][] = [];
  for (const storey of storeys) {
    const moved = separate(points, storey, shift);
    for (const [key, d] of moved) if (d > 0.03) { const [a, b] = key.split(' ').map(Number); notes.push(`${name(a)} und ${name(b)} lagen im Scan zu nah beieinander und sind um ${round(d * 100, 0)} cm auseinandergerückt. Bitte die Dicke der Zwischenwand prüfen.`); }
    // Was sich danach noch überschneidet, ließ sich nicht einordnen. Der kleinere Raum weicht.
    const fits: number[] = [];
    for (const i of [...storey].sort((a, b) => Math.abs(signedArea(points[b])) - Math.abs(signedArea(points[a])))) {
      const hit = fits.find((j) => polygonsOverlap(points[i], points[j]));
      if (hit === undefined) { fits.push(i); continue; }
      beside.push([i]);
      notes.push(`${name(i)} überschneidet sich im Scan mit ${name(hit)} und steht deshalb rechts neben der Wohnung. Mit update_room (moveTo) an seinen Platz schieben.`);
    }
    levels.push(fits);
  }
  if (storeys.length > 1) notes.push(`Die Räume liegen auf ${storeys.length} Etagen. Jede steht für sich im Grundriss, weil ein Projekt nur eine Ebene kennt.`);
  // Die Etage mit den meisten Räumen zuerst, alles Weitere mit Abstand rechts daneben.
  let x = 0;
  for (const g of [...levels, ...beside]) {
    const b = bounds(g.flatMap((i) => points[i]));
    for (const i of g) shift(i, [x - b.minX, -b.minY]);
    x += b.maxX - b.minX + 1;
  }
  return { points: points.map((p) => p.map((q) => q.map((v) => round(v, 4)) as Vec2)), notes };
}

/** Rückt Räume auseinander, zwischen denen keine Wand mehr Platz hat. Liefert je Paar "a b", wie weit. */
function separate(points: Vec2[][], rooms: number[], shift: (i: number, d: Vec2) => void): Map<string, number> {
  const moved = new Map<string, number>();
  for (let pass = 0; pass < 60; pass++) {
    let calm = true;
    for (const [k, a] of rooms.entries()) for (const b of rooms.slice(k + 1)) {
      const overlap = polygonsOverlap(points[a], points[b]), found: { need: number; along: number; inward: Vec2 }[] = [];
      points[a].forEach((_, i) => points[b].forEach((_, j) => {
        const e = edge(points[a], i), f = edge(points[b], j);
        if (dot(e.dir, f.dir) > -0.98) return;
        const gap = -dot(sub(f.mid, e.mid), e.inward), along = Math.min(e.length, dot(sub(f.a, e.a), e.dir)) - Math.max(0, dot(sub(f.b, e.a), e.dir));
        if (gap < MIN_WALL - 1e-4 && gap > -0.35 && along > 0) found.push({ need: MIN_WALL - gap, along, inward: e.inward });
      }));
      if (!found.length) continue;
      // Berühren sich nur zwei Ecken, genügt eine Richtung.
      const push = found.filter((x) => x.along > 0.1).sort((x, y) => y.need - x.need)[0] ?? (overlap ? found.sort((x, y) => x.need - y.need)[0] : undefined);
      if (!push) continue;
      calm = false;
      shift(a, mul(push.inward, push.need / 2));
      shift(b, mul(push.inward, -push.need / 2));
      moved.set(`${a} ${b}`, (moved.get(`${a} ${b}`) ?? 0) + push.need);
    }
    if (calm) break;
  }
  return moved;
}

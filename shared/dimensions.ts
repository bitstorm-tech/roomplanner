import type { CommandCall } from './commands.ts';
import type { Project, Room, Vec2, Vec3 } from './model.ts';
import { add, ceilingHeightAt, cross, dot, EPS, len, mul, pointInPolygon, round, sub, wallFacing, wallFrame, wallHoles, wallIndex, wallTop, type WallHole } from './geometry.ts';

/** Angeschaute oder ausgewählte Fläche. at ist die getroffene Stelle; fehlt sie, gilt die Mitte der Öffnung. */
export interface Surface { room?: string; wall?: string; opening?: string; furniture?: string; marker?: string; part?: string; at?: Vec3 }

/** Maß einer Fläche, das sich in der 3D-Ansicht ablesen und ändern lässt. */
export interface Dimension {
  key: string;
  label: string;
  /** Was sich beim Ändern bewegt. */
  hint: string;
  from: Vec3;
  /** Dieses Ende bewegt sich, wenn sich das Maß ändert. */
  to: Vec3;
  value: number;
  min: number;
  call: (value: number) => CommandCall;
}

const MIN_ROOM = 0.05, MIN_OPENING = 0.2;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const lift = (p: Vec2, z: number): Vec3 => [p[0], p[1], z];
/** Verschiebt eine Wand um delta nach außen. */
function moveWall(room: Room, index: number, delta: number): CommandCall {
  const n = room.points.length, before = (index - 1 + n) % n, g = wallFrame(room, before), k = Math.abs(dot(g.dir, wallFrame(room, index).inward));
  // An einer schiefen Ecke gleitet die Wand an der vorigen entlang, damit diese ihre Richtung behält.
  if (n > 3 && k > 0.3 && k < 0.9999) return { command: 'update_wall', args: { wall: room.walls[before].id, length: round(g.length + delta / k, 4) } };
  return { command: 'update_wall', args: { wall: room.walls[index].id, move: round(delta, 4) } };
}

/** Erste Wand, auf die ein Strahl im Grundriss trifft. */
function wallAhead(room: Room, p: Vec2, dir: Vec2): { index: number; distance: number } | null {
  let best: { index: number; distance: number } | null = null;
  room.points.forEach((_, index) => {
    const f = wallFrame(room, index), c = cross(dir, f.dir), rel = sub(f.start, p);
    if (Math.abs(c) < EPS) return;
    const distance = cross(rel, f.dir) / c, s = cross(rel, dir) / c;
    if (distance > EPS && s > -EPS && s < f.length + EPS && (!best || distance < best.distance)) best = { index, distance };
  });
  return best;
}

/** Maß quer durch den Raum, wie mit dem Laser gemessen. Es bewegt sich die Wand, die der Stelle näher liegt. */
function across(p: Project, room: Room, at: Vec2, dir: Vec2, z: number, key: string, label: string): Dimension[] {
  const ends = [dir, mul(dir, -1)].map((d) => ({ d, hit: wallAhead(room, at, d) }));
  if (ends.some((e) => !e.hit)) return [];
  const [near, far] = ends.map(({ d, hit }) => ({ ...hit!, end: add(at, mul(d, hit!.distance)), slant: Math.abs(dot(d, wallFrame(room, hit!.index).inward)) })).sort((a, b) => a.distance - b.distance);
  // Eine Wand, die fast in Messrichtung läuft, müsste für wenige Zentimeter weit verschoben werden.
  const moving = near.slant > 0.3 ? near : far, fixed = moving === near ? far : near, value = near.distance + far.distance;
  if (moving.slant <= 0.3) return [];
  return [{
    key, label, hint: `Verschiebt die ${wallFacing(room, moving.index, p.site.north)}wand`, from: lift(fixed.end, z), to: lift(moving.end, z), value, min: MIN_ROOM,
    call: (v) => moveWall(room, moving.index, (v - value) * moving.slant),
  }];
}

/** Lichte Höhe an einer Stelle: Raumhöhe oder, unter einer Dachschräge, deren Höhe genau hier. */
function heightAt(room: Room, at: Vec2, own?: string): Dimension {
  const value = ceilingHeightAt(room, at), from = lift(at, 0), to = lift(at, value);
  const slope = value > room.height - 1e-4 ? undefined : room.slopes.find((s) => Math.abs(ceilingHeightAt({ ...room, slopes: [s] }, at) - value) < 1e-6);
  if (!slope) return { key: 'height', label: 'Raumhöhe', hint: 'Ändert die Höhe des ganzen Raums', from, to, value, min: 1, call: (height) => ({ command: 'update_room', args: { room: room.id, height } }) };
  return {
    key: 'height', label: slope.wall === own ? 'Kniestock' : 'Höhe hier', hint: 'Hebt oder senkt die Dachschräge, die Neigung bleibt', from, to, value, min: Math.max(0, value - slope.kneeHeight),
    call: (v) => ({ command: 'update_room', args: { room: room.id, slopes: room.slopes.map((s) => (s === slope ? { ...s, kneeHeight: Math.max(0, s.kneeHeight + v - value) } : s)) } }),
  };
}

/** Freies Wandstück an der Stelle s, waagerecht auf der Höhe z gemessen. Ohne Öffnung endet es am Wandende. */
function clearSpan(p: Project, room: Room, index: number, s: number, z: number) {
  const spans: { from: number; to: number; before?: WallHole; after?: WallHole }[] = [], length = wallFrame(room, index).length;
  let from = 0, before: WallHole | undefined;
  for (const h of wallHoles(p, room, index)) {
    if (z <= h.bottom || z >= h.top) continue;
    if (h.from > from + EPS) spans.push({ from, to: h.from, before, after: h });
    if (h.to > from) { from = h.to; before = h; }
  }
  if (length > from + EPS) spans.push({ from, to: length, before });
  // Nach einer Änderung kann die ausgewählte Stelle in der verschobenen Öffnung liegen: dann zählt das nächste Stück.
  const away = (x: { from: number; to: number }) => Math.max(x.from - s, s - x.to, 0);
  return spans.length ? spans.reduce((a, b) => (away(b) < away(a) ? b : a)) : null;
}

/** Verschiebt eine Öffnung um delta entlang der Wand, von diesem Raum aus gesehen nach rechts. */
function moveHole(h: WallHole, delta: number): CommandCall {
  // Der Nachbarraum misst von der anderen Seite, also in Gegenrichtung.
  return { command: 'update_opening', args: { opening: h.opening.id, offset: round(h.opening.offset + (h.own ? delta : -delta), 4) } };
}

function ofWall(p: Project, room: Room, index: number, at: Vec3): Dimension[] {
  const f = wallFrame(room, index), n = room.points.length, id = room.walls[index].id, prev = (index - 1 + n) % n;
  const s = clamp(dot(sub([at[0], at[1]], f.start), f.dir), 0, f.length), z = clamp(at[2], 0, Math.max(0, Math.min(...wallTop(room, index).map((t) => t[1])) - 0.05));
  const height = heightAt(room, add(f.start, mul(f.dir, s)), id), span = clearSpan(p, room, index, s, z);
  if (span && (span.before || span.after)) {
    const { before, after } = span, value = span.to - span.from, a = lift(add(f.start, mul(f.dir, span.from)), z), b = lift(add(f.start, mul(f.dir, span.to)), z);
    // Zwischen zwei Öffnungen bewegt sich die nähere.
    const left = !!before && (!after || s - span.from < span.to - s), hole = (left ? before : after)!;
    return [{ key: 'gap', label: 'Abstand', hint: 'Verschiebt die ganze Öffnung', from: left ? b : a, to: left ? a : b, value, min: 0, call: (v) => moveHole(hole, left ? value - v : v - value) }, height];
  }
  // Links geht nur, wo die Nachbarwand im rechten Winkel anschließt: Sonst würde sich diese Wand mitdrehen.
  const left = s < f.length / 2 && Math.abs(dot(f.dir, wallFrame(room, prev).inward)) > 0.9999, a = lift(f.start, z), b = lift(f.end, z), moving = left ? prev : (index + 1) % n;
  return [
    {
      key: 'length', label: 'Länge', hint: `Verschiebt die ${wallFacing(room, moving, p.site.north)}wand`, from: left ? b : a, to: left ? a : b, value: f.length, min: MIN_ROOM,
      call: (v) => (left ? moveWall(room, prev, v - f.length) : { command: 'update_wall', args: { wall: id, length: v } }),
    },
    height,
  ];
}

function ofOpening(room: Room, id: string, at?: Vec3): Dimension[] {
  const o = room.openings.find((x) => x.id === id), index = o ? wallIndex(room, o.wall) : -1;
  if (!o || index < 0) return [];
  const f = wallFrame(room, index), end = o.offset + o.width, top = o.sill + o.height, right = f.length - end;
  const s = at ? clamp(dot(sub([at[0], at[1]], f.start), f.dir), o.offset, end) : o.offset + o.width / 2, z = at ? clamp(at[2], o.sill, top) : o.sill + o.height / 2;
  const point = (along: number, height: number) => lift(add(f.start, mul(f.dir, along)), height), set = (args: object): CommandCall => ({ command: 'update_opening', args: { opening: id, ...args } });
  const out: Dimension[] = [
    { key: 'width', label: 'Breite', hint: 'Verschiebt die Kante an der Pfeilspitze', from: point(o.offset, z), to: point(end, z), value: o.width, min: MIN_OPENING, call: (width) => set({ width }) },
    { key: 'height', label: 'Höhe', hint: 'Verschiebt die Oberkante', from: point(s, o.sill), to: point(s, top), value: o.height, min: MIN_OPENING, call: (height) => set({ height }) },
    { key: 'left', label: 'Abstand', hint: 'Verschiebt die ganze Öffnung', from: point(0, z), to: point(o.offset, z), value: o.offset, min: 0, call: (offset) => set({ offset }) },
    { key: 'right', label: 'Abstand', hint: 'Verschiebt die ganze Öffnung', from: point(f.length, z), to: point(end, z), value: Math.max(0, right), min: 0, call: (offsetRight) => set({ offsetRight }) },
  ];
  if (o.type !== 'door' && o.sill > EPS) out.push({ key: 'sill', label: o.type === 'window' ? 'Brüstung' : 'Unterkante', hint: 'Verschiebt die ganze Öffnung', from: point(s, 0), to: point(s, o.sill), value: o.sill, min: 0, call: (sill) => set({ sill }) });
  return out;
}

/** Änderbare Maße einer Fläche, das wichtigste zuerst. Leer, wenn es die Fläche nicht mehr gibt. */
export function dimensionsOf(p: Project, x: Surface): Dimension[] {
  const room = p.rooms.find((r) => r.id === x.room);
  if (!room || x.furniture || x.marker) return [];
  if (x.opening) return ofOpening(room, x.opening, x.at);
  if (!x.at) return [];
  if (x.wall) { const i = wallIndex(room, x.wall); return i < 0 ? [] : ofWall(p, room, i, x.at); }
  const at: Vec2 = [x.at[0], x.at[1]];
  if ((x.part !== 'floor' && x.part !== 'ceiling') || !pointInPolygon(at, room.points)) return [];
  const longest = room.points.map((_, i) => wallFrame(room, i)).reduce((a, b) => (b.length > a.length + EPS ? b : a)), z = x.part === 'floor' ? 0 : ceilingHeightAt(room, at);
  const plan = [...across(p, room, at, longest.dir, z, 'length', 'Länge'), ...across(p, room, at, longest.inward, z, 'width', 'Breite')].filter((d) => len(sub([d.to[0], d.to[1]], [d.from[0], d.from[1]])) > EPS);
  if (x.part === 'floor') return plan;
  // Unter einer Schräge folgt die Maßlinie der Decke nicht mehr waagerecht: dort zählt nur die Höhe.
  return [heightAt(room, at), ...(z > room.height - 1e-4 ? plan : [])];
}

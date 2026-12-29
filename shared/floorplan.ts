import type { Furniture, Opening, Project, Room, Vec2 } from './model.ts';
import { axes, footprint, wallBehind } from './furniture.ts';
import { markerNumber } from './markers.ts';
import { add, bounds, centroid, distanceToSegment, freeSegments, interiorPoint, mul, outerCorners, round, signedArea, sub, wallFrame, wallHoles } from './geometry.ts';

export interface PlanWall { id: string; room: string; pieces: Vec2[][]; label: { at: Vec2; angle: number; length: number; space: number } }
export interface PlanOpening { id: string; room: string; type: Opening['type']; outline: Vec2[]; lines: [Vec2, Vec2][]; arcs: { from: Vec2; to: Vec2; r: number; sweep: 0 | 1 }[]; center: Vec2; inward: Vec2; labelInside: boolean }
export interface PlanRoom { id: string; name: string; polygon: Vec2[]; area: number; label: Vec2 }

export interface PlanFurniture { id: string; room: string; name: string; outline: Vec2[]; front: [Vec2, Vec2]; raised: boolean; label: { at: Vec2; angle: number; width: number; depth: number } }

export interface PlanMarker { id: string; room: string; at: Vec2; number: string; note: string }

/** Dreht Beschriftungen so, dass sie nie auf dem Kopf stehen. */
const upright = (dir: Vec2) => {
  let angle = (Math.atan2(-dir[1], dir[0]) * 180) / Math.PI;
  if (angle > 90.01) angle -= 180;
  if (angle <= -89.99) angle += 180;
  return angle;
};

/** Zeichenelemente des Grundrisses, gemeinsam genutzt von Oberfläche und Server. */
export function planGeometry(p: Project) {
  const walls: PlanWall[] = [], openings: PlanOpening[] = [], rooms: PlanRoom[] = [], furniture: PlanFurniture[] = [], markers: PlanMarker[] = [];
  for (const room of p.rooms) {
    rooms.push({ id: room.id, name: room.name, polygon: room.points, area: Math.abs(signedArea(room.points)), label: interiorPoint(room.points) });
    const outer = outerCorners(p, room);
    const standing = room.furniture.flatMap((f) => { const b = wallBehind(room, f); return b ? [{ ...b, width: f.size[0] }] : []; });
    room.walls.forEach((w, i) => {
      const f = wallFrame(room, i), o = outer[i], holes = wallHoles(p, room, i);
      const inner = (s: number) => add(f.start, mul(f.dir, s)), out = (s: number) => add(inner(s), mul(f.inward, -o.thickness));
      const pieces: Vec2[][] = [];
      let s = 0;
      const push = (a: number, b: number) => {
        if (b - a > 1e-4) pieces.push([inner(a), a === 0 ? o.start : out(a), b === f.length ? o.end : out(b), inner(b)]);
      };
      for (const h of holes) { push(s, h.from); s = Math.max(s, h.to); }
      push(s, f.length);
      // Beschriftung neben Türen und Möbeln statt darüber, sofern dort genug Platz ist.
      const items = standing.filter((b) => b.index === i).map((b) => ({ from: b.offset, to: b.offset + b.width }));
      const free = freeSegments(f.length, [...holes.filter((h) => h.opening.type === 'door'), ...items]);
      const mid = f.length / 2, longest = Math.max(0, ...free.map(([a, b]) => b - a));
      const space = items.length && longest >= 0.45 ? Math.min(0.75, longest) : 0.75;
      const best = free.filter(([a, b]) => b - a >= space).map(([a, b]) => Math.min(b - space / 2, Math.max(a + space / 2, mid))).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0] ?? mid;
      walls.push({ id: w.id, room: room.id, pieces, label: { at: add(inner(best), mul(f.inward, 0.17)), angle: upright(f.dir), length: f.length, space } });
      for (const h of holes) if (h.own) openings.push(planOpening(room, i, h.opening, h.depth));
    });
    for (const f of room.furniture) furniture.push(planFurniture(room.id, f));
    for (const m of room.markers) markers.push({ id: m.id, room: room.id, at: m.position, number: markerNumber(m.id), note: m.note });
  }
  return { rooms, walls, openings, furniture, markers };
}

function planFurniture(room: string, f: Furniture): PlanFurniture {
  const outline = footprint(f), item = { id: f.id, room, name: f.name, outline, raised: f.elevation > 1 };
  if (!f.footprint) {
    const { right, front } = axes(f.rotation), shift = mul(front, -Math.min(0.05, f.size[1] / 4));
    return { ...item, front: [add(outline[3], shift), add(outline[2], shift)], label: { at: f.position, angle: upright(right), width: f.size[0], depth: f.size[1] } };
  }
  const at = centroid(outline), i = f.footprint.frontEdge, a = outline[i], b = outline[(i + 1) % outline.length];
  // Beide Enden um denselben Anteil zum Schwerpunkt ziehen. So bleibt der Strich parallel und im Möbel.
  const fraction = Math.min(0.5, 0.05 / distanceToSegment(at, a, b));
  const inset = (q: Vec2) => add(q, mul(sub(at, q), fraction));
  const radius = Math.min(...outline.map((p, j) => distanceToSegment(at, p, outline[(j + 1) % outline.length])));
  return { ...item, front: [inset(a), inset(b)], label: { at, angle: upright(sub(b, a)), width: radius * 1.8, depth: radius } };
}

function planOpening(room: Room, i: number, o: Opening, depth: number): PlanOpening {
  const f = wallFrame(room, i), at = (s: number, d: number) => add(add(f.start, mul(f.dir, s)), mul(f.inward, -d));
  const a = o.offset, b = o.offset + o.width, lines: [Vec2, Vec2][] = [], arcs: PlanOpening['arcs'] = [];
  if (o.type === 'window') for (const d of [0, depth * 0.4, depth * 0.6, depth]) lines.push([at(a, d), at(b, d)]);
  else if (o.type === 'passage') lines.push([at(a, 0), at(b, 0)], [at(a, depth), at(b, depth)]);
  else {
    const face = o.swing === 'in' ? 0 : depth, sign = o.swing === 'in' ? -1 : 1, r = o.width / o.leaves;
    const leaf = (s: number, toRight: boolean) => {
      const pivot = at(s, face), tip = at(s, face + sign * r), closed = at(s + (toRight ? r : -r), face);
      lines.push([pivot, tip]);
      arcs.push({ from: tip, to: closed, r, sweep: toRight === (o.swing === 'in') ? 0 : 1 });
    };
    if (o.leaves === 2) { leaf(a, true); leaf(b, false); }
    else leaf(o.hinge === 'left' ? a : b, o.hinge === 'left');
  }
  return { id: o.id, room: room.id, type: o.type, outline: [at(a, 0), at(a, depth), at(b, depth), at(b, 0)], lines, arcs, center: at((a + b) / 2, depth / 2), inward: f.inward, labelInside: o.type === 'door' && o.swing === 'in' };
}

/** SVG-Koordinaten: y zeigt nach unten. */
export const flip = (v: Vec2): Vec2 => [round(v[0], 4), round(-v[1], 4)];
export const path = (pts: Vec2[], close = true) => `M${pts.map((q) => flip(q).join(' ')).join('L')}${close ? 'Z' : ''}`;
export const arcPath = (a: PlanOpening['arcs'][number]) => `M${flip(a.from).join(' ')}A${a.r} ${a.r} 0 0 ${a.sweep} ${flip(a.to).join(' ')}`;
export const formatM = (v: number) => v.toFixed(2).replace('.', ',');

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function floorplanSvg(p: Project, width = 1200): string {
  const g = planGeometry(p);
  const pts = g.walls.flatMap((w) => w.pieces.flat());
  const b = pts.length ? bounds(pts) : { minX: 0, minY: 0, maxX: 4, maxY: 3 };
  const m = 0.9, w = b.maxX - b.minX + 2 * m, h = b.maxY - b.minY + 2 * m, k = Math.max(w, h) / 9;
  const text = (at: Vec2, s: string, size: number, extra = '') => `<text x="${flip(at)[0]}" y="${flip(at)[1]}" font-size="${round(size * k)}" text-anchor="middle" dominant-baseline="middle" ${extra}>${esc(s)}</text>`;
  const parts: string[] = [];
  for (const r of g.rooms) parts.push(`<path d="${path(r.polygon)}" fill="#fbfaf7"/>`);
  for (const wl of g.walls) for (const piece of wl.pieces) parts.push(`<path d="${path(piece)}" fill="#33373b" stroke="#33373b" stroke-width="0.006"/>`);
  for (const o of g.openings) {
    parts.push(`<path d="${path(o.outline)}" fill="#ffffff"/>`);
    for (const l of o.lines) parts.push(`<path d="${path(l, false)}" stroke="#33373b" stroke-width="${round(0.012 * k)}" ${o.type === 'passage' ? 'stroke-dasharray="0.08 0.06"' : ''} fill="none"/>`);
    for (const a of o.arcs) parts.push(`<path d="${arcPath(a)}" stroke="#33373b" stroke-width="${round(0.007 * k)}" fill="none"/>`);
    parts.push(text(add(o.center, mul(o.inward, (o.labelInside ? 0.34 : -0.32) * k)), o.id.split('.')[1], 0.11, 'fill="#1c6ea4"'));
  }
  for (const f of g.furniture) {
    const at = flip(f.label.at), label = f.id.split('.')[1];
    parts.push(`<path d="${path(f.outline)}" fill="#efe9dd" stroke="#6b5f4b" stroke-width="${round(0.012 * k)}" ${f.raised ? 'stroke-dasharray="0.08 0.06"' : ''}/>`, `<path d="${path(f.front, false)}" stroke="#6b5f4b" stroke-width="${round(0.007 * k)}" fill="none"/>`);
    // Lange Namen verkleinern, damit sie ins Möbel passen.
    const size = Math.min(0.11, (f.label.width / k / Math.max(1, label.length)) * 1.6, (f.label.depth / k) * 0.6);
    parts.push(text(f.label.at, label, size, `fill="#574c39" transform="rotate(${round(f.label.angle, 1)} ${at.join(' ')})"`));
  }
  for (const wl of g.walls) {
    const at = flip(wl.label.at);
    const size = wl.label.space < 0.75 ? Math.min(0.12, wl.label.space / (5 * k)) : 0.12;
    parts.push(text(wl.label.at, `${wl.id.split('.')[1]} · ${formatM(wl.label.length)}`, size, `fill="#5a5f64" transform="rotate(${round(wl.label.angle, 1)} ${at.join(' ')})"`));
  }
  for (const r of g.rooms) {
    parts.push(text(add(r.label, [0, 0.11 * k]), r.name, 0.2, 'font-weight="600" fill="#1f2326"'));
    parts.push(text(add(r.label, [0, -0.13 * k]), `${r.id} · ${formatM(r.area)} m²`, 0.13, 'fill="#5a5f64"'));
  }
  for (const mk of g.markers) {
    const [x, y] = flip(mk.at);
    parts.push(`<circle cx="${x}" cy="${y}" r="${round(0.1 * k)}" fill="#b8430f" stroke="#ffffff" stroke-width="${round(0.018 * k)}"/>`, text(mk.at, mk.number, 0.12, 'font-weight="600" fill="#ffffff"'), text(add(mk.at, [0, -0.17 * k]), mk.id.split('.')[1], 0.1, 'fill="#b8430f"'));
  }
  // Nordpfeil und Maßstab
  const nx = b.maxX + m * 0.5, ny = b.maxY + m * 0.45;
  parts.push(`<g transform="translate(${flip([nx, ny]).join(' ')}) rotate(${-p.site.north}) scale(${round(k, 3)})"><path d="M0 -0.22L0.09 0.14L0 0.07L-0.09 0.14Z" fill="#33373b"/></g>`, text([nx, ny - 0.3 * k], 'N', 0.13, 'fill="#33373b"'));
  const sx = b.minX, sy = b.minY - m * 0.6;
  parts.push(`<path d="${path([[sx, sy], [sx + 1, sy]], false)}" stroke="#33373b" stroke-width="${round(0.02 * k)}"/>`, text([sx + 0.5, sy - 0.14 * k], '1 m', 0.12, 'fill="#33373b"'));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(b.minX - m)} ${round(-b.maxY - m)} ${round(w)} ${round(h)}" width="${width}" height="${Math.round((width * h) / w)}" font-family="Helvetica, Arial, sans-serif"><rect x="${round(b.minX - m)}" y="${round(-b.maxY - m)}" width="${round(w)}" height="${round(h)}" fill="#ffffff"/>${parts.join('')}</svg>`;
}

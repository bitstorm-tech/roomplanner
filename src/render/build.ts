import * as THREE from 'three/webgpu';
import type { Furniture, Project, Room, Vec2 } from '../../shared/model.ts';
import { capTop, ceilingHeightAt, ceilingPieces, heightOnTop, interiorPoint, mul, add, outerCorners, sub, dot, cross, wallFrame, wallHoles, wallTop, type WallHole } from '../../shared/geometry.ts';
import { PROJECTION, wallBehind } from '../../shared/furniture.ts';
import { MATERIAL_BY_ID } from '../../shared/materials.ts';
import { buildFurniture } from './furniture.ts';
import { buildGlassBlocks } from './glassBlocks.ts';
import { Faces, Parts, type P3 } from './geometry.ts';
import { aluminium, facade, glass, kelvinColor, lacquer, plinth, rubber, satinGlass, sectionCut, steel, surfaceMaterial } from './materials.ts';
import { LUX_PER_UNIT } from './sky.ts';

/** Grundriss (x, y) und Höhe in Koordinaten von Three.js. */
export const toWorld = (p: Vec2, h: number): P3 => [p[0], h, -p[1]];

export interface BuiltScene {
  root: THREE.Group;
  /** Nur von innen sichtbar: Decken und Leuchten. */
  ceilings: THREE.Object3D[];
  /** Nur in der Modellansicht sichtbar. */
  ground: THREE.Object3D;
  /** Scheiben und andere Teile, die nur der Path-Tracer sieht. */
  tracedOnly: THREE.Object3D[];
  /** Lichter, die nur das Echtzeitbild braucht. */
  rasterOnly: THREE.Object3D[];
  /** Aufgestellte Möbel, je Stück eine Gruppe. */
  furniture: THREE.Object3D[];
  /** Namen von Möbeln, deren Modell sich nicht laden ließ. */
  missing: string[];
  dispose(): void;
}

const CASING = 0.045, LINING = 0.022;

export async function buildScene(p: Project): Promise<BuiltScene> {
  const root = new THREE.Group();
  const out: BuiltScene = {
    root, ceilings: [], ground: new THREE.Group(), tracedOnly: [], rasterOnly: [], furniture: [], missing: [],
    dispose() { root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.userData.sharedGeometry) m.geometry.dispose(); (o as THREE.Light).isLight && (o as any).dispose?.(); }); root.removeFromParent(); },
  };
  for (const room of p.rooms) root.add(await buildRoom(p, room, out));
  if (p.rooms.length) {
    const c = interiorPoint(p.rooms[0].points);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(120, 64).rotateX(-Math.PI / 2).toNonIndexed(), plinth());
    disc.position.set(c[0], -0.06, -c[1]);
    disc.receiveShadow = true;
    out.ground = disc;
    root.add(disc);
  }
  return out;
}

async function buildRoom(p: Project, room: Room, out: BuiltScene): Promise<THREE.Group> {
  const group = new THREE.Group();
  const finishes = room.walls.map((w) => w.finish ?? room.wallFinish);
  const [[floorMat, ceilMat], wallMats, lowerMats] = await Promise.all([
    Promise.all([surfaceMaterial(room.floor), surfaceMaterial(room.ceiling)]),
    Promise.all(finishes.map((f) => surfaceMaterial(f))),
    Promise.all(finishes.map((f) => (f.lower ? surfaceMaterial(f.lower) : null))),
  ]);
  const mesh = (parent: THREE.Object3D, f: Faces, m: THREE.Material, userData: object) => {
    if (f.empty) return null;
    const x = new THREE.Mesh(f.build(), m);
    x.castShadow = x.receiveShadow = true;
    Object.assign(x.userData, userData);
    parent.add(x);
    return x;
  };

  // Boden
  const floor = new Faces();
  polygon(floor, room.points, () => 0, [0, 1, 0]);
  mesh(group, floor, floorMat, { room: room.id, part: 'floor' });

  // Decke mit Schrägen
  const ceiling = new Faces();
  for (const piece of ceilingPieces(room)) {
    const q = piece.polygon, h = q.map((v) => ceilingHeightAt(room, v));
    const a = new THREE.Vector3(...toWorld(q[0], h[0])), n = new THREE.Vector3();
    for (let i = 1; i + 1 < q.length && n.lengthSq() < 1e-8; i++) n.crossVectors(new THREE.Vector3(...toWorld(q[i], h[i])).sub(a), new THREE.Vector3(...toWorld(q[i + 1], h[i + 1])).sub(a));
    n.normalize();
    if (n.y > 0) n.negate();
    polygon(ceiling, q, (v) => ceilingHeightAt(room, v), [n.x, n.y, n.z]);
  }
  const ceil = mesh(group, ceiling, ceilMat, { room: room.id, part: 'ceiling' });
  if (ceil) out.ceilings.push(ceil);

  const outer = outerCorners(p, room);
  room.walls.forEach((wall, i) => {
    const f = wallFrame(room, i), g = new THREE.Group(), x = f.dir, z = f.inward;
    // Lokales System der Wand: X von links nach rechts, Y nach oben, Z in den Raum.
    g.matrix.makeBasis(new THREE.Vector3(x[0], 0, -x[1]), new THREE.Vector3(0, 1, 0), new THREE.Vector3(z[0], 0, -z[1])).setPosition(f.start[0], 0, -f.start[1]);
    g.matrixAutoUpdate = false;
    group.add(g);
    const t = outer[i].thickness, holes = wallHoles(p, room, i), top = wallTop(room, i), data = { room: room.id, wall: wall.id };
    const s0 = dot(sub(outer[i].start, f.start), f.dir), s1 = dot(sub(outer[i].end, f.start), f.dir);

    const inner = new Faces(), outside = new Faces(), cap = new Faces(), reveal = new Faces(), sill = new Faces();
    const lower = finishes[i].lower, split = lower?.height ?? 0, depth = lower ? (MATERIAL_BY_ID.get(lower.material)?.depth ?? 0) : 0, low = new Faces();
    wallFace(inner, 0, f.length, 0, 1, top, holes, split);
    if (lower) lowerFace(low, room, i, top, holes, split, depth);
    wallFace(outside, s0, s1, -t, -1, top, holes);
    const cuts = [0, ...top.slice(1, -1).map((q) => q[0]), f.length];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k], b = cuts[k + 1], ha = heightOnTop(top, a), hb = heightOnTop(top, b);
      cap.quad([[a, ha, 0], [b, hb, 0], [k + 2 === cuts.length ? s1 : b, hb, -t], [k === 0 ? s0 : a, ha, -t]], [0, 1, 0], (q) => [q[0], q[2]]);
    }
    for (const h of holes) {
      const { from: a, to: b, bottom: lo, top: hi } = h, uv = (q: P3): [number, number] => [q[0] + q[2], q[1]];
      // Die Laibung setzt die Oberfläche fort, auch die eines unteren Teils.
      const mid = Math.min(hi, Math.max(lo, split));
      for (const [to, y0, y1, z] of [[low, lo, mid, depth], [reveal, mid, hi, 0]] as const) {
        if (y1 - y0 < 1e-6) continue;
        to.quad([[a, y0, z], [a, y1, z], [a, y1, -t], [a, y0, -t]], [1, 0, 0], uv);
        to.quad([[b, y0, z], [b, y1, z], [b, y1, -t], [b, y0, -t]], [-1, 0, 0], uv);
      }
      const [over, zo] = hi < split ? ([low, depth] as const) : ([reveal, 0] as const), [under, zu] = lo < split ? ([low, depth] as const) : ([reveal, 0] as const);
      over.quad([[a, hi, zo], [b, hi, zo], [b, hi, -t], [a, hi, -t]], [0, -1, 0], (q) => [q[0], q[2]]);
      const base: [P3, P3, P3, P3] = [[a, lo, 0], [b, lo, 0], [b, lo, -t], [a, lo, -t]];
      if (lo > 0.001) under.quad([[a, lo, zu], [b, lo, zu], base[2], base[3]], [0, 1, 0], (q) => [q[0], q[2]]);
      else {
        // Boden läuft in der Laibung weiter, mit durchgehendem Muster.
        const w = (q: P3) => add(add(f.start, mul(f.dir, q[0])), mul(f.inward, q[2]));
        sill.quad(base, [0, 1, 0], (q) => w(q));
      }
    }
    mesh(g, inner, wallMats[i], { ...data, part: 'wall' });
    mesh(g, reveal, wallMats[i], { ...data, part: 'wall' });
    if (lowerMats[i]) mesh(g, low, lowerMats[i]!, { ...data, part: 'wall' });
    mesh(g, outside, facade(), { ...data, part: 'wall' });
    mesh(g, cap, sectionCut(), { ...data, part: 'wall' });
    mesh(g, sill, floorMat, { room: room.id, part: 'floor' });
    if (room.skirting) molding(g, room, i, holes, room.skirting, data);
    if (lower?.trim) molding(g, room, i, holes, lower.trim, data, split);
    for (const h of holes) if (h.own) (h.opening.type === 'window' ? buildWindow : h.opening.type === 'door' ? buildDoor : () => {})(g, h, { ...data, opening: h.opening.id }, out);
  });

  if (room.lamp.on) buildLamp(group, room, out);
  await Promise.all(room.furniture.map(async (f) => {
    try {
      const { group: piece, glass: panes } = await buildFurniture(f, { room: room.id, furniture: f.id });
      const wall = f.asset === PROJECTION && f.params?.cover === 'wall' ? wallBehind(room, f)?.index : undefined;
      if (wall !== undefined) {
        // Der Belag, der an der Wand auf halber Höhe des Vorsprungs liegt.
        const lower = finishes[wall].lower;
        coverProjection(piece, f, lower && lower.height > f.elevation + f.size[2] / 2 ? lowerMats[wall]! : wallMats[wall]);
      }
      group.add(piece);
      if (f.asset !== PROJECTION) out.furniture.push(piece);
      out.tracedOnly.push(...panes);
    } catch (e) {
      // Ein fehlendes Modell darf den Rest der Wohnung nicht verschwinden lassen.
      console.error(e);
      out.missing.push(f.name);
    }
  }));
  return group;
}

/** Überzieht eine Vorwand rundum mit dem Belag der Wand, das Muster an jeder Seite senkrecht ausgerichtet. */
function coverProjection(piece: THREE.Group, f: Furniture, material: THREE.Material) {
  const [w, d, h] = f.size, x = w / 2, q = new Faces(), left = f.position[0] + f.position[1];
  q.quad([[-x, 0, d], [x, 0, d], [x, h, d], [-x, h, d]], [0, 0, 1], (p) => [p[0] + left, p[1]]);
  q.quad([[-x, h, 0], [x, h, 0], [x, h, d], [-x, h, d]], [0, 1, 0], (p) => [p[0] + left, h + d - p[2]]);
  q.quad([[-x, 0, 0], [-x, 0, d], [-x, h, d], [-x, h, 0]], [-1, 0, 0], (p) => [p[2] - d - x + left, p[1]]);
  q.quad([[x, 0, 0], [x, 0, d], [x, h, d], [x, h, 0]], [1, 0, 0], (p) => [x + d - p[2] + left, p[1]]);
  const body = piece.children[0] as THREE.Mesh;
  body.geometry.dispose();
  body.geometry = q.build();
  body.material = material;
}

function polygon(f: Faces, pts: Vec2[], h: (p: Vec2) => number, n: P3) {
  const tris = THREE.ShapeUtils.triangulateShape(pts.map((q) => new THREE.Vector2(...q)), []);
  for (const [a, b, c] of tris) f.tri(toWorld(pts[a], h(pts[a])), toWorld(pts[b], h(pts[b])), toWorld(pts[c], h(pts[c])), n, pts[a], pts[b], pts[c]);
}

/** Wandfläche als senkrechte Streifen, aus denen die Öffnungen ausgespart sind. Sie beginnt in der Höhe from. */
function wallFace(f: Faces, s0: number, s1: number, z: number, nz: 1 | -1, top: [number, number][], holes: Pick<WallHole, 'from' | 'to' | 'bottom' | 'top'>[], from = 0) {
  const cuts = [...new Set([s0, s1, ...(from ? capTop(top, from) : top).map((t) => t[0]), ...holes.flatMap((h) => [h.from, h.to])])].filter((s) => s >= s0 - 1e-9 && s <= s1 + 1e-9).sort((a, b) => a - b);
  for (let i = 0; i + 1 < cuts.length; i++) {
    const a = cuts[i], b = cuts[i + 1], m = (a + b) / 2;
    if (b - a < 1e-6) continue;
    const inside = holes.filter((h) => m > h.from && m < h.to).sort((x, y) => x.bottom - y.bottom), ha = heightOnTop(top, a), hb = heightOnTop(top, b);
    let ya = Math.min(from, ha), yb = Math.min(from, hb);
    const put = (ya: number, yb: number, ta: number, tb: number) => {
      if (Math.max(ta - ya, tb - yb) > 1e-6) f.quad([[a, ya, z], [b, yb, z], [b, tb, z], [a, ta, z]], [0, 0, nz], (q) => [q[0], q[1]]);
    };
    for (const h of inside) {
      if (h.bottom > Math.max(ya, yb)) put(ya, yb, h.bottom, h.bottom);
      ya = Math.max(ya, h.top); yb = Math.max(yb, h.top);
    }
    put(ya, yb, ha, hb);
  }
}

/** Unterer Teil einer geteilten Wand: ein Belag, der um depth vor der Wand steht und oben mit einer Kante abschließt. */
function lowerFace(f: Faces, room: Room, i: number, top: [number, number][], holes: WallHole[], height: number, depth: number) {
  const L = wallFrame(room, i).length, back = capTop(top, height), edge = capTop(wallTop(room, i, depth), height), cut = holes.filter((h) => h.bottom < height).map(({ from, to, bottom, top: t }) => ({ from, to, bottom, top: Math.min(t, height) }));
  // An vorspringenden Ecken reicht der Belag bis zu dem der Nachbarwand, in Innenecken stößt er an sie.
  const [m0, m1] = miters(room, i), s0 = Math.min(0, m0 * depth), s1 = L + Math.max(0, m1 * depth);
  wallFace(f, s0, s1, depth, 1, edge, cut);
  if (!depth) return;
  const uv = (q: P3): [number, number] => [q[0], q[1] - q[2]], close = (at: number, s: number) => {
    const h = heightOnTop(back, at), l = Math.hypot(depth, s - at), n: P3 = [(s < at ? -depth : depth) / l, 0, -Math.abs(s - at) / l];
    f.quad([[at, 0, 0], [s, 0, depth], [s, h, depth], [at, h, 0]], n, uv);
  };
  if (s0 < 0) close(0, s0);
  if (s1 > L) close(L, s1);
  const cuts = [...new Set([0, L, ...[...back, ...edge].map((e) => e[0]), ...cut.flatMap((h) => [h.from, h.to])])].filter((s) => s >= 0 && s <= L).sort((a, b) => a - b);
  for (let k = 0; k + 1 < cuts.length; k++) {
    const a = cuts[k], b = cuts[k + 1], m = (a + b) / 2;
    // An der Decke endet der Belag bündig, in einer Öffnung an ihrer Laibung. Nur eine Schräge über dieser Wand steigt noch bis zu seiner Vorderkante.
    if ((heightOnTop(top, m) <= height + 1e-6 && heightOnTop(edge, m) - heightOnTop(back, m) < 1e-6) || cut.some((h) => m > h.from && m < h.to && h.top >= height)) continue;
    f.quad([[a, heightOnTop(back, a), 0], [b, heightOnTop(back, b), 0], [b === L ? s1 : b, heightOnTop(edge, b), depth], [a === 0 ? s0 : a, heightOnTop(edge, a), depth]], [0, 1, 0], uv);
  }
}

/** Verschiebung beider Enden einer Wand je Meter Tiefe, damit Bauteile davor in den Ecken auf Gehrung stoßen. */
function miters(room: Room, i: number): [number, number] {
  const n = room.points.length, f = wallFrame(room, i);
  return [(i - 1 + n) % n, (i + 1) % n].map((j) => {
    const other = wallFrame(room, j), k = cross(other.dir, f.dir);
    // Schnitt der um 1 nach innen versetzten Wandlinien.
    return Math.abs(k) < 0.05 ? 0 : cross(sub(f.inward, other.inward), other.dir) / k;
  }) as [number, number];
}

/** Sockelleiste oder, ab der Höhe base, Abschlussleiste über einem Belag. */
function molding(g: THREE.Group, room: Room, i: number, holes: WallHole[], spec: { height: number; color: string }, data: object, base = 0) {
  const f = wallFrame(room, i), d = 0.014, c = Math.min(0.004, spec.height / 3), h = base + spec.height, top = wallTop(room, i), [m0, m1] = miters(room, i);
  const blocks = holes.filter((x) => x.bottom < h && x.top > base).map((x) => { const e = x.opening.type === 'door' ? CASING : 0; return [x.from - e, x.to + e]; });
  // Wo die Decke zu niedrig ist, entfällt die Leiste.
  const cuts = capTop(top, h);
  for (let k = 0; k + 1 < cuts.length; k++) if (Math.min(cuts[k][1], cuts[k + 1][1]) < h - 1e-6) blocks.push([cuts[k][0], cuts[k + 1][0]]);
  blocks.sort((a, b) => a[0] - b[0]);
  const runs: { a: number; b: number; ma: number; mb: number }[] = [];
  let s = 0, open = true;
  for (const [a, b] of blocks) {
    if (a > s + 0.002) runs.push({ a: s, b: a, ma: open ? m0 : 0, mb: 0 });
    s = Math.max(s, b); open = false;
  }
  if (f.length > s + 0.002) runs.push({ a: s, b: f.length, ma: open ? m0 : 0, mb: m1 });
  const q = new Faces(), uv = (v: P3): [number, number] => [v[0], v[1]];
  for (const { a, b, ma, mb } of runs) {
    const A = (z: number) => a + ma * z, B = (z: number) => b + mb * z, r = Math.SQRT1_2;
    q.quad([[A(d), base, d], [B(d), base, d], [B(d), h - c, d], [A(d), h - c, d]], [0, 0, 1], uv);
    q.quad([[A(d), h - c, d], [B(d), h - c, d], [B(d - c), h, d - c], [A(d - c), h, d - c]], [0, r, r], uv);
    q.quad([[A(d - c), h, d - c], [B(d - c), h, d - c], [b, h, 0], [a, h, 0]], [0, 1, 0], uv);
    if (base) q.quad([[a, base, 0], [b, base, 0], [B(d), base, d], [A(d), base, d]], [0, -1, 0], uv);
    if (!ma) q.quad([[a, base, 0], [a, base, d], [a, h - c, d], [a, h, 0]], [-1, 0, 0], uv);
    if (!mb) q.quad([[b, base, 0], [b, base, d], [b, h - c, d], [b, h, 0]], [1, 0, 0], uv);
  }
  if (q.empty) return;
  const m = new THREE.Mesh(q.build(), lacquer(spec.color));
  m.castShadow = m.receiveShadow = true;
  Object.assign(m.userData, data, { part: 'wall' });
  g.add(m);
}

function pane(g: THREE.Object3D, m: THREE.Material, x0: number, x1: number, y0: number, y1: number, z: number, data: object, out: BuiltScene, matrix?: THREE.Matrix4) {
  const f = new Faces();
  f.quad([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], [0, 0, 1], (q) => [q[0], q[1]]);
  const geo = f.build();
  if (matrix) geo.applyMatrix4(matrix);
  const mesh = new THREE.Mesh(geo, m);
  Object.assign(mesh.userData, data);
  // Tageslicht erreicht den Raum ohne Umweg über Brechung; hält das Bild rauscharm.
  (mesh as any).visibleToShadowRays = false;
  g.add(mesh);
  out.tracedOnly.push(mesh);
}

function buildWindow(g: THREE.Object3D, h: WallHole, data: object, out: BuiltScene) {
  if (h.opening.style === 'glass-block') return buildGlassBlocks(g, h, data);
  const o = h.opening, x0 = h.from, x1 = h.to, y0 = h.bottom, y1 = h.top, D = h.depth, white = lacquer(o.frameColor), parts = new Parts();
  const fd = Math.min(0.072, Math.max(0.03, D * 0.8)), setback = Math.min(0.1, Math.max(0, (D - fd) * 0.4)), zo = -D + setback, zi = zo + fd, fw = 0.052;
  parts.frame(white, x0, x1, y0, y1, fw, zo, zi, 0.004);
  const n = o.leaves, ix0 = x0 + fw - 0.012, ix1 = x1 - fw + 0.012, w = (ix1 - ix0) / n, sw = 0.062, sz0 = zi - 0.05, sz1 = zi + 0.014;
  for (let i = 0; i < n; i++) {
    const a = ix0 + i * w + (i ? 0.0015 : 0), b = ix0 + (i + 1) * w - (i < n - 1 ? 0.0015 : 0), lo = y0 + fw - 0.012, hi = y1 - fw + 0.012;
    parts.frame(white, a, b, lo, hi, sw, sz0, sz1, 0.005);
    // Glasleiste und Dichtung
    parts.frame(rubber(), a + sw - 0.004, b - sw + 0.004, lo + sw - 0.004, hi - sw + 0.004, 0.007, sz0 + 0.012, sz0 + 0.036, 0.001);
    pane(g, glass(), a + sw - 0.002, b - sw + 0.002, lo + sw - 0.002, hi - sw + 0.002, sz0 + 0.024, data, out);
    // Griff: beim zweiflügeligen Fenster am rechten Flügel, sonst gegenüber den Bändern.
    const right = n === 1 ? o.hinge === 'left' : i % 2 === 0;
    if (n === 1 || i % 2 === 1 || (n % 2 === 1 && i === n - 1)) {
      const hx = right ? b - sw / 2 : a + sw / 2, hy = lo + (hi - lo) * (y0 < 0.3 ? 0.48 : 0.42);
      parts.box(steel(), [hx - 0.013, hy - 0.034, sz1], [hx + 0.013, hy + 0.034, sz1 + 0.009], 0.003);
      parts.cylinder(steel(), [hx, hy, sz1 + 0.008], [hx, hy, sz1 + 0.042], 0.0065);
      parts.cylinder(steel(), [hx, hy, sz1 + 0.042], [hx, hy - 0.112, sz1 + 0.042], 0.0085, undefined, true);
    }
  }
  if (y0 > 0.05) {
    parts.box(white, [x0 + 0.001, y0 - 0.001, zi - 0.004], [x1 - 0.001, y0 + 0.02, 0.03], 0.003);
    if (!h.interior) parts.box(aluminium(), [x0 + 0.001, y0 - 0.002, -D - 0.035], [x1 - 0.001, y0 + 0.004, zo + 0.004], 0.001);
  }
  parts.build(g, data);
}

function buildDoor(g: THREE.Object3D, h: WallHole, data: object, out: BuiltScene) {
  const o = h.opening, x0 = h.from, x1 = h.to, y0 = h.bottom, y1 = h.top, D = h.depth, frame = lacquer(o.frameColor), leafMat = lacquer(o.color), parts = new Parts();
  // Futter und Bekleidung auf beiden Wandseiten
  parts.frame(frame, x0, x1, y0, y1, LINING, -D, 0, 0.0015, true);
  for (const [a, b] of [[0, 0.012], [-D - 0.012, -D]]) parts.frame(frame, x0 - CASING, x1 + CASING, y0, y1 + CASING, CASING + LINING - 0.004, a, b, 0.004, true);
  const T = Math.min(0.04, D * 0.6), into = o.swing === 'in', face = into ? -0.004 : -D + 0.004, back = into ? face - T : face + T;
  // Falz hinter dem Türblatt
  const stop: [number, number] = into ? [back - 0.018, back - 0.002] : [back + 0.002, back + 0.018];
  parts.frame(frame, x0 + LINING - 0.002, x1 - LINING + 0.002, y0, y1 - LINING + 0.002, 0.016, stop[0], stop[1], 0.002, true);
  const gap = 0.003, W = (x1 - x0 - 2 * LINING - gap * (o.leaves + 1)) / o.leaves, H = y1 - LINING - gap - (y0 + 0.006);
  const leaf = (pivotX: number, dir: 1 | -1, active: boolean) => {
    const angle = ((o.open * Math.PI) / 180) * (into ? -1 : 1) * dir;
    // Eigenes System des Blatts: x ab Band, y ab Unterkante, z = 0 auf der Bandseite.
    const m = new THREE.Matrix4().makeRotationY(angle).setPosition(pivotX, y0 + 0.006, face);
    const X = (v: number) => v * dir, z0 = into ? -T : 0, z1 = into ? 0 : T;
    const box = (mat: THREE.Material, a: number, b: number, lo: number, hi: number, za: number, zb: number, bevel = 0.002) => parts.box(mat, [Math.min(X(a), X(b)), lo, za], [Math.max(X(a), X(b)), hi, zb], bevel, m);
    if (o.style === 'flush') box(leafMat, 0, W, 0, H, z0, z1);
    else {
      const st = Math.min(0.12, W * 0.18), bottom = 0.2, xs: [number, number] = [Math.min(X(0), X(W)), Math.max(X(0), X(W))];
      const field = (lo: number, hi: number) => {
        const a = xs[0] + st, b = xs[1] - st;
        if (o.style === 'glass') {
          pane(g, satinGlass(), a - 0.005, b + 0.005, lo - 0.005, hi + 0.005, (z0 + z1) / 2, data, out, m);
          for (const [p, q] of [[z1 - 0.012, z1 - 0.002], [z0 + 0.002, z0 + 0.012]]) parts.frame(leafMat, a - 0.001, b + 0.001, lo - 0.001, hi + 0.001, 0.012, p, q, 0.003, false, m);
        } else {
          box(leafMat, dir === 1 ? st - 0.005 : st - 0.005, W - st + 0.005, lo - 0.005, hi + 0.005, z0 + 0.012, z1 - 0.012, 0.001);
          for (const [p, q] of [[z1 - 0.014, z1 - 0.003], [z0 + 0.003, z0 + 0.014]]) parts.frame(leafMat, a - 0.001, b + 0.001, lo - 0.001, hi + 0.001, 0.02, p, q, 0.005, false, m);
        }
      };
      box(leafMat, 0, st, 0, H, z0, z1);
      box(leafMat, W - st, W, 0, H, z0, z1);
      box(leafMat, st - 0.002, W - st + 0.002, 0, bottom, z0, z1);
      box(leafMat, st - 0.002, W - st + 0.002, H - st, H, z0, z1);
      if (o.style === 'panel') {
        const mid = 0.93;
        box(leafMat, st - 0.002, W - st + 0.002, mid - 0.07, mid + 0.07, z0, z1);
        field(bottom, mid - 0.07);
        field(mid + 0.07, H - st);
      } else field(bottom, H - st);
    }
    // Bänder
    for (const y of [0.22, H - 0.22]) parts.cylinder(steel(), [X(0.001), y - 0.045, into ? 0.005 : -0.005], [X(0.001), y + 0.045, into ? 0.005 : -0.005], 0.0075, m);
    if (!active) return;
    // Drückergarnitur auf beiden Seiten
    const hx = X(W - 0.06), hy = 1.05 - 0.006;
    if (hy + 0.05 > H) return;
    for (const s of [1, -1]) {
      const z = s === 1 ? z1 : z0;
      parts.cylinder(steel(), [hx, hy, z], [hx, hy, z + s * 0.008], 0.026, m);
      parts.cylinder(steel(), [hx, hy, z + s * 0.008], [hx, hy, z + s * 0.05], 0.0095, m);
      parts.cylinder(steel(), [hx, hy, z + s * 0.05], [hx - dir * 0.115, hy, z + s * 0.05], 0.0095, m, true);
      parts.cylinder(steel(), [hx, hy - 0.072, z], [hx, hy - 0.072, z + s * 0.008], 0.026, m);
      parts.box(rubber(), [hx - 0.003, hy - 0.082, Math.min(z + s * 0.004, z + s * 0.0084)], [hx + 0.003, hy - 0.064, Math.max(z + s * 0.004, z + s * 0.0084)], 0, m);
    }
  };
  if (o.leaves === 2) {
    leaf(x0 + LINING + gap, 1, o.hinge === 'left');
    leaf(x1 - LINING - gap, -1, o.hinge === 'right');
  } else if (o.hinge === 'left') leaf(x0 + LINING + gap, 1, true);
  else leaf(x1 - LINING - gap, -1, true);
  parts.build(g, data);
}

function buildLamp(group: THREE.Group, room: Room, out: BuiltScene) {
  const p = interiorPoint(room.points), h = ceilingHeightAt(room, p), r = 0.19, lamp = new THREE.Group();
  const color = kelvinColor(room.lamp.kelvin), radiance = room.lamp.lumens / LUX_PER_UNIT / (Math.PI * Math.PI * r * r);
  const body = new THREE.Mesh(new THREE.CylinderGeometry(r + 0.008, r + 0.008, 0.05, 64, 1).toNonIndexed(), lacquer('#f3f2ee'));
  body.position.y = -0.025;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(r, 48).rotateX(Math.PI / 2).toNonIndexed(), new THREE.MeshStandardMaterial({ color: '#000000', emissive: color, emissiveIntensity: radiance }));
  disc.position.y = -0.0515;
  const light = new THREE.PointLight(color, room.lamp.lumens / LUX_PER_UNIT / Math.PI, 0, 2);
  light.position.y = -0.12;
  lamp.add(body, disc, light);
  lamp.position.set(p[0], h, -p[1]);
  group.add(lamp);
  out.ceilings.push(lamp);
  out.rasterOnly.push(light);
}

import * as THREE from 'three/webgpu';
import { footprintProblem, resolveParams, specProblems, validSize, type ParamValue, type ParamValues } from '../../shared/models.ts';
import { WOODS, type Grain, type Kit, type Model } from './defineModel.ts';
import { Parts } from './geometry.ts';
import { aluminium, custom, glass, lacquer, metal, satinGlass, steel, veneer } from './materials.ts';

const AXES = ['x', 'y', 'z'] as const;

/** Legt Texturen in echter Größe auf: u entlang der Faser, v quer dazu, jedes Teil mit eigenem Ausschnitt. */
function meterUv(g: THREE.BufferGeometry, grain?: Grain) {
  const p = g.attributes.position, uv = new Float32Array(p.count * 2), box = new THREE.Box3().setFromBufferAttribute(p as THREE.BufferAttribute);
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const along = grain ? AXES.indexOf(grain) : [0, 1, 2].reduce((a, b) => (size.getComponent(b) > size.getComponent(a) + 1e-6 ? b : a));
  const cut = (k: number) => { const s = Math.sin(mid.x * 127.1 + mid.y * 311.7 + mid.z * 74.7 + k * 19.3) * 43758.5453; return (s - Math.floor(s)) * 2.4; };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), du = cut(1), dv = cut(2);
  for (let i = 0; i + 2 < p.count; i += 3) {
    a.fromBufferAttribute(p, i); b.fromBufferAttribute(p, i + 1); c.fromBufferAttribute(p, i + 2);
    const n = b.clone().sub(a).cross(c.clone().sub(a)).toArray().map(Math.abs), face = n.indexOf(Math.max(...n));
    const u = face === along ? (face + 1) % 3 : along, v = 3 - face - u;
    [a, b, c].forEach((q, k) => uv.set([q.getComponent(u) + du, q.getComponent(v) + dv], (i + k) * 2));
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

class KitParts extends Parts {
  grain?: Grain;
  matrix = new THREE.Matrix4();
  readonly bounds = new THREE.Box3();

  override add(material: THREE.Material, geometry: THREE.BufferGeometry) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    meterUv(g, this.grain);
    g.applyMatrix4(this.matrix);
    this.bounds.union(new THREE.Box3().setFromBufferAttribute(g.attributes.position as THREE.BufferAttribute));
    super.add(material, g);
  }
}

/** Baut ein Modell. textures lädt die verwendeten Oberflächen nach; ohne Aufruf bleibt es bei reiner Geometrie. */
export function buildModel(model: Model, values: ParamValues) {
  const parts = new KitParts(), waiting = new Set<() => Promise<unknown>>();
  const cut = (grain: Grain | undefined, fn: () => void) => { parts.grain = grain; try { fn(); } finally { parts.grain = undefined; } };
  const kit: Kit = {
    THREE,
    wood: (kind, roughness = 0.5) => { const v = veneer(WOODS[kind as keyof typeof WOODS] ?? kind, roughness); waiting.add(v.load); return v.material; },
    paint: lacquer,
    metal: (kind) => (kind === 'steel' ? steel() : kind === 'aluminium' ? aluminium() : metal(kind)),
    glass: (kind) => (kind === 'satin' ? satinGlass() : glass()),
    material: custom,
    box: (m, a, b, o = {}) => cut(o.grain, () => parts.box(m, a, b, o.bevel ?? 0.0012)),
    frame: (m, a, b, width, o = {}) => cut(o.grain, () => parts.frame(m, Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1]), width, Math.min(a[2], b[2]), Math.max(a[2], b[2]), o.bevel ?? 0.0015)),
    cylinder: (m, a, b, r, o = {}) => cut(o.grain, () => parts.cylinder(m, a, b, r, undefined, o.round)),
    extrude: (m, outline, z0, z1, o = {}) => cut(o.grain, () => {
      const shape = new THREE.Shape(outline.map((q) => new THREE.Vector2(...q))), bevel = Math.min(o.bevel ?? 0.0012, Math.abs(z1 - z0) / 3);
      for (const h of o.holes ?? []) shape.holes.push(new THREE.Path(h.map((q) => new THREE.Vector2(...q))));
      // Die Fase nach innen, damit der Umriss sein Maß behält.
      const g = new THREE.ExtrudeGeometry(shape, { depth: Math.abs(z1 - z0) - 2 * bevel, bevelEnabled: bevel > 0, bevelSize: bevel, bevelOffset: -bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: 24 });
      parts.add(m, g.translate(0, 0, Math.min(z0, z1) + bevel));
    }),
    lathe: (m, profile, at = [0, 0, 0]) => parts.add(m, new THREE.LatheGeometry(profile.map((q) => new THREE.Vector2(...q)), 64).translate(...at)),
    mesh: (m, g, o = {}) => cut(o.grain, () => parts.add(m, g)),
    group: ({ at = [0, 0, 0], turn = [0, 0, 0] }, build) => {
      const outer = parts.matrix, [x, y, z] = turn.map(THREE.MathUtils.degToRad);
      parts.matrix = outer.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)), new THREE.Vector3(1, 1, 1)));
      try { build(); } finally { parts.matrix = outer; }
    },
  };
  model.build(kit, resolveParams(model.params, values, true));
  const group = new THREE.Group();
  parts.build(group, {});
  return { meshes: group.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>[], bounds: parts.bounds, textures: () => Promise.all([...waiting].map((load) => load())) };
}

const TOLERANCE = 0.01, ORIGIN = 0.005, MAX_TRIANGLES = 500_000;
const cm = (v: number) => `${Math.round(v * 1000) / 10} cm`;

/** Baut das Modell mit den Vorgaben und mit jedem einzelnen Grenzwert und vergleicht mit den angegebenen Maßen. */
export function modelProblems(model: Model): string[] {
  if (!model || typeof model !== 'object') return ['Die Datei braucht "export default defineModel({ … })".'];
  for (const k of ['name', 'description', 'source'] as const) if (typeof model[k] !== 'string' || !model[k].trim()) return [`Es fehlt ${k}.`];
  if (typeof model.size !== 'function' || typeof model.build !== 'function' || !model.params || typeof model.params !== 'object') return ['Es fehlen params, size oder build.'];
  const specs = specProblems(model.params);
  if (specs.length) return specs;
  const cases: ParamValues[] = [{}];
  for (const [k, s] of Object.entries(model.params)) {
    const values: ParamValue[] = 'min' in s ? [s.min, s.max] : 'options' in s ? Object.keys(s.options) : typeof s.default === 'boolean' ? [!s.default] : [];
    for (const v of values) cases.push({ [k]: v });
  }
  for (const given of cases) {
    const out = caseProblems(model, given);
    if (out.length) return out;
  }
  return [];
}

function caseProblems(model: Model, given: ParamValues): string[] {
  const at = Object.keys(given).length ? ` (bei ${Object.entries(given).map(([k, v]) => `${k} = ${v}`).join(', ')})` : '';
  try {
    const params = resolveParams(model.params, given), size = model.size(params);
    if (!validSize(size)) return [`size liefert keine gültigen Maße [Breite, Tiefe, Höhe]${at}.`];
    if (model.footprint !== undefined) {
      const problem = footprintProblem(model.footprint(params), size);
      if (problem) return [problem + at];
    }
    const { meshes, bounds: b } = buildModel(model, given);
    const triangles = meshes.reduce((s, m) => s + m.geometry.attributes.position.count / 3, 0), sound = meshes.every((m) => m.geometry.attributes.position.array.every(Number.isFinite));
    for (const m of meshes) m.geometry.dispose();
    if (!triangles || !sound) return [`build erzeugt keine gültige Geometrie${at}.`];
    if (triangles > MAX_TRIANGLES) return [`${Math.round(triangles)} Dreiecke${at}, erlaubt sind ${MAX_TRIANGLES}.`];
    const built = [b.max.x - b.min.x, b.max.z - b.min.z, b.max.y - b.min.y], out: string[] = [];
    if (built.some((v, i) => Math.abs(v - size[i]) > TOLERANCE)) out.push(`Gebaut wird ${built.map(cm).join(' × ')}, size sagt ${size.map(cm).join(' × ')} (Breite × Tiefe × Höhe)${at}.`);
    if (Math.abs(b.min.y) > ORIGIN) out.push(`Die Unterkante liegt bei y = ${cm(b.min.y)} statt 0${at}.`);
    if (Math.abs(b.min.z) > ORIGIN) out.push(`Die Rückseite liegt bei z = ${cm(b.min.z)} statt 0${at}.`);
    if (Math.abs(b.min.x + b.max.x) / 2 > ORIGIN) out.push(`Die Mitte liegt bei x = ${cm((b.min.x + b.max.x) / 2)} statt 0${at}.`);
    return out;
  } catch (e) {
    return [`Das Modell bricht ab${at}: ${e instanceof Error ? e.message : String(e)}`];
  }
}

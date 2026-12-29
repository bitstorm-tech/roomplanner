import { defineModel } from '../render/defineModel.ts';
import type { Vec2, Vec3 } from '../../shared/model.ts';

// y zählt ab dem Fußboden, das WC hängt mit der Oberkante der Keramik auf RIM.
const MAT = 0.004, MAT_WIDTH = 0.39, MAT_TOP = 0.45;
const RIM = 0.41, W = 0.355, D = 0.52;
const SEAT = { half: 0.18, back: 0.094, front: 0.521, top: 0.4195 };
const LID = { back: 0.113, bottom: 0.4215, top: 0.431, lift: 0.036 };

/** Querschnitte der Keramik von unten nach oben: [Höhe, halbe Breite, Ausladung]. Breiten aus der Punktwolke, Ausladung nach Foto. */
const SECTIONS: Vec3[] = [
  [0.063, 0.106, 0.315], [0.085, 0.119, 0.355], [0.115, 0.134, 0.394], [0.145, 0.145, 0.425], [0.175, 0.153, 0.452], [0.205, 0.159, 0.47],
  [0.245, 0.166, 0.488], [0.285, 0.171, 0.501], [0.325, 0.1745, 0.511], [0.365, 0.1768, 0.517], [RIM, W / 2, D],
];

/** Linke hintere Ecke, gerade Seite, runde Front, gerade Seite, rechte hintere Ecke. Punkte als [x, z]. */
function bowl(half: number, back: number, front: number, steps = 56): Vec2[] {
  const round = Math.min(half * 1.13, front - back), middle = front - round, side = 8, points: Vec2[] = [];
  for (let i = 0; i < side; i++) points.push([-half, back + ((middle - back) * i) / side]);
  for (let i = 0; i <= steps; i++) {
    const a = (Math.PI * i) / steps;
    points.push([-half * Math.cos(a), middle + round * Math.sin(a)]);
  }
  for (let i = side - 1; i >= 0; i--) points.push([half, back + ((middle - back) * i) / side]);
  return points;
}

/** Hinten schwingen Ring und Deckel nach oben. */
const lift = (z: number) => LID.lift * Math.min(1, Math.max(0, (0.25 - z) / (0.25 - LID.back))) ** 2.4;

export default defineModel({
  name: 'Camargue San Francisco 2.0 Wand-WC',
  description: 'Wandhängendes WC in D-Form, weiße Keramik, flacher Sitz mit geschlossenem Deckel und zwei verchromten Scharnierkappen. Dahinter die weiße Schallschutzmatte bis zum Boden.',
  source: 'BAUHAUS 31098829 (52,5 × 35,5 × 35 cm), Foto und Punktwolke des eingebauten WCs. https://www.bauhaus.info/wand-wc/camargue-san-francisco-wand-wc-set-20/p/31098829',
  params: {},
  size: () => [MAT_WIDTH, MAT + SEAT.front, Math.max(MAT_TOP, LID.top + LID.lift)],
  footprint: () => {
    const front = bowl(SEAT.half, 0, MAT + SEAT.front, 13).filter(([, z], i, all) => i >= 8 && i < all.length - 8 && z > 0).reverse();
    return { points: [[-MAT_WIDTH / 2, 0], [MAT_WIDTH / 2, 0], ...front], frontEdge: 2 + 6 };
  },
  build({ THREE, paint, material, metal, box, cylinder, mesh, group }) {
    const ceramic = material({ color: '#f4f4f1', roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.03 });
    const plastic = material({ color: '#f5f4f1', roughness: 0.22, clearcoat: 0.4, clearcoatRoughness: 0.12 });

    /** Verbindet gleich lange Ringe zu einer glatten Haut. */
    const skin = (m: typeof ceramic, rings: Vec3[][], closed: boolean) => {
      const n = rings[0].length, index: number[] = [];
      for (let r = 0; r + 1 < rings.length; r++) for (let i = 0; i < (closed ? n : n - 1); i++) {
        const a = r * n + i, b = r * n + ((i + 1) % n), c = a + n, d = b + n;
        index.push(a, b, c, b, d, c);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(rings.flat(2), 3));
      g.setIndex(index);
      g.computeVertexNormals();
      mesh(m, g);
    };

    box(paint('#efefec', 0.85), [-MAT_WIDTH / 2, 0, 0], [MAT_WIDTH / 2, MAT_TOP, MAT], { bevel: 0.0008 });

    group({ at: [0, 0, MAT] }, () => {
      const curve = new THREE.CatmullRomCurve3(SECTIONS.map((s) => new THREE.Vector3(...s)), false, 'centripetal');
      const ring = (y: number, half: number, front: number): Vec3[] => bowl(half, 0, front).map(([x, z]) => [x, y, z]);
      const [first, last] = [SECTIONS[0], SECTIONS[SECTIONS.length - 1]], rings: Vec3[][] = [], EDGE = 0.007, FOOT = 0.012;
      const cap = (y: number, half: number, front: number, scales: number[]) => scales.map((s) => ring(y, half * s, front * s));
      rings.push(...cap(first[0], first[1] - FOOT, first[2] - FOOT, [0.001, 0.4, 0.8, 0.97]));
      // Unten und oben laufen die Kanten im Viertelkreis aus.
      for (let i = 0; i <= 6; i++) { const a = (Math.PI / 2) * (i / 6), q = curve.getPointAt(0); rings.push(ring(q.x + FOOT * (1 - Math.cos(a)), q.y - FOOT * (1 - Math.sin(a)), q.z - FOOT * (1 - Math.sin(a)))); }
      for (const p of curve.getPoints(48)) if (p.x > first[0] + FOOT + 0.003 && p.x < RIM - EDGE - 0.001) rings.push(ring(p.x, p.y, p.z));
      for (let i = 0; i <= 6; i++) { const a = (Math.PI / 2) * (i / 6), cut = EDGE * (1 - Math.cos(a)); rings.push(ring(RIM - EDGE * (1 - Math.sin(a)), last[1] - cut, last[2] - cut)); }
      rings.push(...cap(RIM, last[1] - EDGE, last[2] - EDGE, [0.97, 0.8, 0.4, 0.001]));
      skin(ceramic, rings, false);

      /** Platte mit runden Kanten. rise: Anteil des Schwungs an Unter- und Oberseite. */
      const slab = (back: number, bottom: number, top: number, rise: Vec2, r: number, inset = 0) => {
        const half = SEAT.half - inset, front = SEAT.front - inset, outline = bowl(half, back, front), mid = (back + front) / 2;
        // Die hintere Kante ist leicht nach innen gewölbt.
        for (let i = 1; i < 12; i++) { const t = i / 12; outline.push([half * (1 - 2 * t), back + 0.002 * Math.sin(Math.PI * t)]); }
        const at = (cut: number, s: number, y: number, k: number): Vec3[] => outline.map(([x, z]) => {
          const px = x * (1 - cut / half) * s, pz = mid + (z - mid) * (1 - cut / (front - mid)) * s;
          return [px, y + lift(pz) * k, pz];
        });
        const inner = [0.001, 0.15, 0.3, 0.45, 0.6, 0.7, 0.8, 0.88, 0.95], layers: Vec3[][] = inner.map((s) => at(r, s, bottom, rise[0]));
        for (let i = 0; i <= 5; i++) { const a = (Math.PI / 2) * (i / 5); layers.push(at(r * (1 - Math.sin(a)), 1, bottom + r * (1 - Math.cos(a)), rise[0])); }
        for (let i = 0; i <= 5; i++) { const a = (Math.PI / 2) * (i / 5); layers.push(at(r * (1 - Math.cos(a)), 1, top - r * (1 - Math.sin(a)), rise[1])); }
        layers.push(...inner.toReversed().map((s) => at(r, s, top, rise[1])));
        skin(plastic, layers, true);
      };
      slab(SEAT.back, RIM + 0.002, SEAT.top, [0, 1], 0.0033);
      slab(LID.back, LID.bottom, LID.top, [1, 1], 0.004);
      // Schmaler Kern, damit durch die Fugen kein Licht fällt.
      slab(LID.back + 0.012, RIM - 0.002, LID.bottom + 0.002, [0, 1], 0.001, 0.012);

      const chrome = metal('steel');
      for (const x of [-0.08, 0.08]) cylinder(chrome, [x, RIM - 0.001, 0.079], [x, RIM + 0.005, 0.079], 0.0275);
    });
  },
});

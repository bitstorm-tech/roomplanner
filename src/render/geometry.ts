import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type P3 = [number, number, number];

/** Sammelt ebene Flächen mit UV-Koordinaten in Metern. */
export class Faces {
  private p: number[] = [];
  private n: number[] = [];
  private t: number[] = [];

  tri(a: P3, b: P3, c: P3, n: P3, ua: [number, number], ub: [number, number], uc: [number, number]) {
    // Umlaufsinn an der gewünschten Normalen ausrichten.
    const x = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), y = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), z = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (x * n[0] + y * n[1] + z * n[2] < 0) { [b, c] = [c, b]; [ub, uc] = [uc, ub]; }
    this.p.push(...a, ...b, ...c);
    this.n.push(...n, ...n, ...n);
    this.t.push(...ua, ...ub, ...uc);
  }

  quad(q: [P3, P3, P3, P3], n: P3, uv: (p: P3) => [number, number]) {
    this.tri(q[0], q[1], q[2], n, uv(q[0]), uv(q[1]), uv(q[2]));
    this.tri(q[0], q[2], q[3], n, uv(q[0]), uv(q[2]), uv(q[3]));
  }

  get empty() { return this.p.length === 0; }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.t, 2));
    return g;
  }
}

/** Sammelt Bauteile je Material und fasst sie zu möglichst wenigen Netzen zusammen. */
export class Parts {
  private map = new Map<THREE.Material, THREE.BufferGeometry[]>();

  add(material: THREE.Material, geometry: THREE.BufferGeometry, matrix?: THREE.Matrix4) {
    let g = geometry.index ? geometry.toNonIndexed() : geometry;
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    g.clearGroups();
    if (matrix) g = g.applyMatrix4(matrix);
    this.map.set(material, [...(this.map.get(material) ?? []), g]);
  }

  /** Quader mit gebrochenen Kanten zwischen zwei Eckpunkten. */
  box(material: THREE.Material, a: P3, b: P3, bevel = 0.002, matrix?: THREE.Matrix4) {
    const s = [0, 1, 2].map((i) => Math.abs(b[i] - a[i])), r = Math.min(bevel, ...s.map((v) => v / 2.01));
    const g = r > 0.0002 ? new RoundedBoxGeometry(s[0], s[1], s[2], 2, r) : new THREE.BoxGeometry(s[0], s[1], s[2]);
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    this.add(material, g, matrix);
  }

  /** Rahmen mit Gehrung: Außenmaß x0..x1, y0..y1, Profilbreite w, Tiefe z0..z1. open = unten offen (Türzarge). */
  frame(material: THREE.Material, x0: number, x1: number, y0: number, y1: number, w: number, z0: number, z1: number, bevel = 0.003, open = false, matrix?: THREE.Matrix4) {
    const b = Math.min(bevel, w / 3, (z1 - z0) / 3), s = new THREE.Shape();
    if (open) {
      s.moveTo(x0 + b, y0); s.lineTo(x0 + b, y1 - b); s.lineTo(x1 - b, y1 - b); s.lineTo(x1 - b, y0);
      s.lineTo(x1 - w + b, y0); s.lineTo(x1 - w + b, y1 - w + b); s.lineTo(x0 + w - b, y1 - w + b); s.lineTo(x0 + w - b, y0);
      s.closePath();
    } else {
      s.moveTo(x0 + b, y0 + b); s.lineTo(x1 - b, y0 + b); s.lineTo(x1 - b, y1 - b); s.lineTo(x0 + b, y1 - b); s.closePath();
      const h = new THREE.Path();
      h.moveTo(x0 + w - b, y0 + w - b); h.lineTo(x0 + w - b, y1 - w + b); h.lineTo(x1 - w + b, y1 - w + b); h.lineTo(x1 - w + b, y0 + w - b); h.closePath();
      s.holes.push(h);
    }
    const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0 - 2 * b, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 2, curveSegments: 1 });
    g.translate(0, 0, z0 + b);
    this.add(material, g, matrix);
  }

  cylinder(material: THREE.Material, from: P3, to: P3, r: number, matrix?: THREE.Matrix4, round = false) {
    const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to), d = b.clone().sub(a), l = d.length();
    const g = round ? new THREE.CapsuleGeometry(r, l, 8, 24) : new THREE.CylinderGeometry(r, r, l, 32);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    g.applyMatrix4(new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
    this.add(material, g, matrix);
  }

  build(parent: THREE.Object3D, userData: object) {
    for (const [material, list] of this.map) {
      const geometry = list.length > 1 ? mergeGeometries(list)! : list[0];
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = mesh.receiveShadow = true;
      Object.assign(mesh.userData, userData);
      parent.add(mesh);
    }
  }
}

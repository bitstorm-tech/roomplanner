import * as THREE from 'three/webgpu';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { glassBlockGrid, type WallHole } from '../../shared/geometry.ts';
import { Parts } from './geometry.ts';
import { blockGlass, mortar } from './materials.ts';

/** Gepresstes Glas mit gerundeten Kanten und unterschiedlich gewellten Sichtflächen.
 * Eine feste Phase je Stein hält die Form bei jedem Neuaufbau gleich. */
function block(w: number, h: number, d: number, segments: number, phase: number) {
  const geometry = new THREE.BoxGeometry(w, h, d, segments, segments, 1);
  const p = geometry.attributes.position, radius = Math.min(0.009, d / 4);
  const inner = new THREE.Vector3(w / 2 - radius, h / 2 - radius, d / 2 - radius);
  const v = new THREE.Vector3(), center = new THREE.Vector3(), min = inner.clone().negate();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    center.copy(v).clamp(min, inner);
    v.sub(center).setLength(radius).add(center);
    const edge = Math.min(w / 2 - Math.abs(v.x), h / 2 - Math.abs(v.y));
    const x = v.x * 80 + phase, y = v.y * 80 + Math.sign(v.z) * phase;
    const wave = Math.sin(x + Math.sin(y * 1.4)) * Math.cos(y + 0.6 * Math.sin(x))
      + 0.38 * Math.sin(2.4 * x + y) * Math.sin(1.7 * y - x);
    // Der umlaufende Pressrand bricht das Licht auch bei frontalem Blick.
    const rim = 0.003 * Math.exp(-(((edge - 0.014) / 0.007) ** 2));
    const ripple = THREE.MathUtils.smoothstep(edge, 0, 0.026) * 0.0026 * wave;
    v.z += Math.sign(v.z) * Math.min(1, d / 0.04) * (rim + ripple);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.computeVertexNormals();
  return geometry;
}

export function buildGlassBlocks(g: THREE.Object3D, h: WallHole, data: object) {
  const { columns, rows, pitchX, pitchY } = glassBlockGrid(h.opening);
  const joint = 0.012, depth = Math.min(0.08, h.depth * 0.8), z = -h.depth / 2;
  const grout = mortar(h.opening.frameColor), parts = new Parts(), stones: THREE.BufferGeometry[] = [];
  const bar = (x: number, y: number, w: number, height: number) =>
    parts.box(grout, [x, y, z - depth * 0.44], [x + w, y + height, z + depth * 0.44], 0);
  // Halbe Fuge am Rand. Die Steine greifen seitlich in den Mörtel ein.
  for (let r = 0; r <= rows; r++) {
    const y = h.bottom + r * pitchY;
    bar(h.from, r ? y - joint / 2 : y, h.opening.width, r && r < rows ? joint : joint / 2);
  }
  // Bei großen Feldern die Gesamtzahl der Dreiecke begrenzen.
  const segments = THREE.MathUtils.clamp(Math.floor(160 / Math.sqrt(columns * rows)), 4, 32);
  for (let r = 0; r < rows; r++) {
    const y = h.bottom + r * pitchY;
    for (let c = 0; c <= columns; c++) {
      const x = h.from + c * pitchX;
      bar(c ? x - joint / 2 : x, y + joint / 2, c && c < columns ? joint : joint / 2, pitchY - joint);
      if (c === columns) continue;
      const stone = block(pitchX - joint + 0.004, pitchY - joint + 0.004, depth, segments, 1.7 + c * 2.3 + r * 3.8);
      stones.push(stone.translate(x + pitchX / 2, y + pitchY / 2, z));
    }
  }
  parts.build(g, data);
  const glass = new THREE.Mesh(mergeGeometries(stones)!.toNonIndexed(), blockGlass());
  Object.assign(glass.userData, data);
  Object.assign(glass, { visibleToShadowRays: false });
  g.add(glass);
}

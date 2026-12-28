import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { assetUrl } from '../../shared/assets.ts';
import type { Furniture } from '../../shared/model.ts';
import { axes } from '../../shared/furniture.ts';
import type { Model } from './defineModel.ts';
import { buildModel } from './kit.ts';

interface Part { geometry: THREE.BufferGeometry; material: THREE.MeshStandardMaterial; glass: boolean }

/** Modelle sind in sich geschlossen. Verweist eines doch nach außen, wird nichts nachgeladen. */
const manager = new THREE.LoadingManager();
manager.setURLModifier((url) => {
  if (url.startsWith('blob:') || url.startsWith('/api/assets/')) return url;
  throw new Error('Das Modell verweist auf fremde Dateien.');
});
const loader = new GLTFLoader(manager);
/** GLB-Modelle ändern sich nie und werden von allen Exemplaren geteilt. */
const models = new Map<string, Promise<Part[]>>();
const metals = new Set<THREE.MeshStandardMaterial>();
/** Metalle aller geladenen Modelle; sie brauchen in der Echtzeitansicht eine gespiegelte Umgebung. */
export const furnitureMetals = () => [...metals];

async function load(f: Furniture): Promise<Part[]> {
  const url = assetUrl(f.asset, f.version);
  if (typeof f.version === 'string') return buildCode(url, f);
  let p = models.get(url);
  if (!p) {
    p = loader.loadAsync(url).then(({ scene }) => split(scene));
    p.catch(() => models.delete(url));
    models.set(url, p);
  }
  return p;
}

/** Modell als Code. Jedes Exemplar hat eigene Geometrie, weil sich die eingestellten Werte unterscheiden können. */
async function buildCode(url: string, f: Furniture): Promise<Part[]> {
  const { default: model } = (await import(/* @vite-ignore */ url)) as { default: Model };
  const { meshes, textures } = buildModel(model, f.params ?? {});
  await textures();
  return meshes.map(({ geometry, material }) => {
    if (material.metalness > 0.5) metals.add(material);
    return { geometry, material, glass: material.transmission > 0.5 };
  });
}

/** Fasst alle Bauteile eines Modells je Material zusammen, in der einheitlichen Form, die der Path-Tracer erwartet. */
function split(scene: THREE.Object3D): Part[] {
  scene.updateMatrixWorld(true);
  const byMaterial = new Map<THREE.MeshStandardMaterial, THREE.BufferGeometry[]>();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const material = mesh.material as THREE.MeshStandardMaterial;
    byMaterial.set(material, [...(byMaterial.get(material) ?? []), flatten(mesh)]);
  });
  return [...byMaterial].map(([material, list]) => ({ material, glass: finish(material), geometry: list.length > 1 ? mergeGeometries(list)! : list[0] }));
}

function flatten(mesh: THREE.Mesh): THREE.BufferGeometry {
  const { attributes, index } = mesh.geometry, count = index ? index.count : attributes.position.count, out = new THREE.BufferGeometry();
  // Gespiegelte Objekte kehren den Umlaufsinn um.
  const mirrored = mesh.matrixWorld.determinant() < 0;
  for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]] as const) {
    const source = attributes[name], data = new Float32Array(count * size);
    if (source)
      for (let i = 0; i < count; i++) {
        const k = mirrored ? i - (i % 3) + [0, 2, 1][i % 3] : i, v = index ? index.getX(k) : k;
        for (let c = 0; c < size; c++) data[i * size + c] = source.getComponent(v, c);
      }
    out.setAttribute(name, new THREE.BufferAttribute(data, size));
  }
  return out.applyMatrix4(mesh.matrixWorld);
}

/** Gleicht das Material an die übrige Szene an. Liefert true bei Glas. */
function finish(m: THREE.MeshStandardMaterial): boolean {
  m.shadowSide = THREE.DoubleSide;
  for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = 16;
  // Wie bei den Wandfarben: Reines Weiß gibt es nicht.
  const peak = Math.max(m.color.r, m.color.g, m.color.b);
  if (m.metalness < 0.5 && peak > 0.85) m.color.multiplyScalar(0.85 / peak);
  if (m.metalness > 0.5 && !m.metalnessMap) metals.add(m);
  return ((m as THREE.MeshPhysicalMaterial).transmission ?? 0) > 0.5;
}

/** Stellt ein Möbel auf. glass enthält Scheiben, die nur der Path-Tracer zeichnen soll. */
export async function buildFurniture(f: Furniture, userData: object): Promise<{ group: THREE.Group; glass: THREE.Mesh[] }> {
  const group = new THREE.Group(), glass: THREE.Mesh[] = [], { front } = axes(f.rotation), d = f.size[1] / 2;
  for (const p of await load(f)) {
    const mesh = new THREE.Mesh(p.geometry, p.material);
    mesh.castShadow = mesh.receiveShadow = !p.glass;
    Object.assign(mesh.userData, userData, { sharedGeometry: typeof f.version === 'number' });
    if (p.glass) { (mesh as any).visibleToShadowRays = false; glass.push(mesh); }
    group.add(mesh);
  }
  // Nullpunkt des Modells ist die Mitte der Rückseite, im Projekt steht die Mitte der Stellfläche.
  group.position.set(f.position[0] - front[0] * d, f.elevation, -(f.position[1] - front[1] * d));
  group.rotation.y = (f.rotation * Math.PI) / 180;
  return { group, glass };
}

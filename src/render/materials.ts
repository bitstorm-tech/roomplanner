import * as THREE from 'three/webgpu';
import type { Finish } from '../../shared/model.ts';
import { MATERIAL_BY_ID, ROUGHNESS_MEAN, TEXTURE_MEAN, VENEER, type MaterialDef } from '../../shared/materials.ts';

const loader = new THREE.TextureLoader();
const sources = new Map<string, Promise<THREE.Texture>>();

function load(file: string, srgb: boolean): Promise<THREE.Texture> {
  let p = sources.get(file);
  if (!p) {
    p = loader.loadAsync(`/textures/${file}.jpg`).then((t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 16;
      return t;
    }, () => {
      sources.delete(file);
      throw new Error('Die Oberflächentexturen fehlen. Einmal "bun run textures" ausführen und den Server neu starten.');
    });
    sources.set(file, p);
  }
  return p;
}

const cache = new Map<string, Promise<THREE.MeshPhysicalMaterial>>();

/** Material für eine Oberfläche. UV-Koordinaten der Geometrie sind Meter. */
export function surfaceMaterial(f: Finish): Promise<THREE.MeshPhysicalMaterial> {
  const key = JSON.stringify([f.material, f.color ?? '', f.rotation ?? 0]);
  let p = cache.get(key);
  if (!p) {
    p = build(f);
    p.catch(() => cache.delete(key));
    cache.set(key, p);
  }
  return p;
}

async function build(f: Finish): Promise<THREE.MeshPhysicalMaterial> {
  const def = MATERIAL_BY_ID.get(f.material) ?? MATERIAL_BY_ID.get('paint')!;
  const tintable = def.tintable !== false;
  const m = new THREE.MeshPhysicalMaterial({ roughness: def.roughness, color: tintable ? (f.color ?? def.color) : '#ffffff' });
  // Kein Baustoff reflektiert mehr als etwa 85 %; reines Weiß würde Räume ausgewaschen wirken lassen.
  const peak = Math.max(m.color.r, m.color.g, m.color.b);
  if (tintable && peak > 0.85) m.color.multiplyScalar(0.85 / peak);
  if (def.clearcoat) { m.clearcoat = def.clearcoat; m.clearcoatRoughness = 0.35; }
  await applyTextures(m, def, f.rotation);
  m.shadowSide = THREE.DoubleSide;
  return m;
}

async function applyTextures(m: THREE.MeshPhysicalMaterial, def: MaterialDef, rotation = 0) {
  if (def.texture) {
    const tintable = def.tintable !== false;
    const [color, normal, rough] = await Promise.all([load(`${def.texture}_color`, true), load(`${def.texture}_normal`, false), load(`${def.texture}_rough`, false)]);
    const place = (t: THREE.Texture) => {
      const c = t.clone();
      c.repeat.setScalar(1 / def.tileSize);
      c.rotation = (rotation * Math.PI) / 180;
      return c;
    };
    m.map = place(color);
    m.normalMap = place(normal);
    m.roughnessMap = place(rough);
    m.normalScale.setScalar(def.normalScale);
    if (tintable) m.color.multiplyScalar(1 / TEXTURE_MEAN);
    m.roughness = Math.min(1, def.roughness / ROUGHNESS_MEAN);
  }
}

const solid = new Map<string, THREE.MeshPhysicalMaterial>();
function once(key: string, make: () => THREE.MeshPhysicalMaterial) {
  let m = solid.get(key);
  if (!m) {
    m = make();
    m.shadowSide = THREE.DoubleSide;
    solid.set(key, m);
  }
  return m;
}

const lacquerColor = (hex: string) => {
  const c = new THREE.Color(hex), peak = Math.max(c.r, c.g, c.b);
  return peak > 0.82 ? c.multiplyScalar(0.82 / peak) : c;
};
/** Seidenmatter Lack für Türen, Zargen, Fensterrahmen und Leisten. */
export const lacquer = (hex: string, roughness = 0.38) => once(`lacquer${hex}${roughness}`, () => new THREE.MeshPhysicalMaterial({ color: lacquerColor(hex), roughness }));
export const steel = () => once('steel', () => new THREE.MeshPhysicalMaterial({ color: '#c9c6c0', metalness: 1, roughness: 0.28 }));
export const aluminium = () => once('alu', () => new THREE.MeshPhysicalMaterial({ color: '#a9acad', metalness: 1, roughness: 0.45 }));
export const metal = (kind: 'brass' | 'black') => once(kind, () => new THREE.MeshPhysicalMaterial(kind === 'brass' ? { color: '#c9a35c', metalness: 1, roughness: 0.3 } : { color: '#1c1c1c', roughness: 0.45 }));
/** Frei bestimmtes Material für Möbel. Gleiche Angaben ergeben dasselbe Material. */
export function custom(p: THREE.MeshPhysicalMaterialParameters) {
  const make = () => {
    const m = new THREE.MeshPhysicalMaterial({ shadowSide: THREE.DoubleSide, ...p }), peak = Math.max(m.color.r, m.color.g, m.color.b);
    if (m.metalness < 0.5 && m.transmission < 0.5 && peak > 0.82) m.color.multiplyScalar(0.82 / peak);
    return m;
  };
  // Texturen lassen sich nicht vergleichen, solche Materialien bleiben eigenständig.
  return Object.values(p).every((v) => typeof v !== 'object') ? once(`custom${JSON.stringify(p)}`, make) : make();
}

const veneers = new Map<string, { material: THREE.MeshPhysicalMaterial; load: () => Promise<void> }>();
/** Holzoberfläche ohne Fugen. Die Textur kommt erst mit load, damit sich Modelle auch ohne Browser vermessen lassen. */
export function veneer(hex: string, roughness: number) {
  const key = `${hex}${roughness}`;
  let v = veneers.get(key);
  if (!v) {
    const material = new THREE.MeshPhysicalMaterial({ color: lacquerColor(hex), roughness, shadowSide: THREE.DoubleSide });
    let loading: Promise<void> | null = null;
    v = { material, load: () => (loading ??= applyTextures(material, { ...VENEER, roughness }).catch((e) => { loading = null; throw e; })) };
    veneers.set(key, v);
  }
  return v;
}
export const rubber = () => once('rubber', () => new THREE.MeshPhysicalMaterial({ color: '#1a1a1a', roughness: 0.8 }));
export const sectionCut = () => once('cut', () => new THREE.MeshPhysicalMaterial({ color: '#4a4d50', roughness: 0.9 }));
export const facade = () => once('facade', () => new THREE.MeshPhysicalMaterial({ color: '#dedad2', roughness: 0.95 }));
export const plinth = () => once('plinth', () => new THREE.MeshPhysicalMaterial({ color: '#d9d6d0', roughness: 0.95 }));
export const glass = () => once('glass', () => new THREE.MeshPhysicalMaterial({ color: '#f4faf7', transmission: 1, thickness: 0, roughness: 0, ior: 1.5, side: THREE.DoubleSide }));
export const satinGlass = () => once('satin', () => new THREE.MeshPhysicalMaterial({ color: '#eef4f1', transmission: 1, thickness: 0, roughness: 0.45, ior: 1.5, side: THREE.DoubleSide }));
export const blockGlass = () => once('block-glass', () => new THREE.MeshPhysicalMaterial({ color: '#eaf2eb', transmission: 0.98, thickness: 0.08, roughness: 0.1, ior: 1.51, side: THREE.DoubleSide }));
export const mortar = (hex: string) => once(`mortar${hex}`, () => new THREE.MeshPhysicalMaterial({ color: lacquerColor(hex), roughness: 0.92 }));

/** Farbe eines Temperaturstrahlers, auf Leuchtdichte 1 normiert. */
export function kelvinColor(k: number): THREE.Color {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332, g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755, b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  const c = new THREE.Color().setRGB(Math.min(1, r / 255), Math.min(1, Math.max(0, g / 255)), Math.min(1, Math.max(0, b / 255)), THREE.SRGBColorSpace);
  return c.multiplyScalar(1 / (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b));
}

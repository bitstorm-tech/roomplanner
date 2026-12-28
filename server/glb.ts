import sharp from 'sharp';
import { CommandError } from '../shared/commands.ts';
import type { Vec3 } from '../shared/model.ts';
import { round } from '../shared/geometry.ts';

export const MAX_BYTES = 60_000_000, MAX_TRIANGLES = 500_000, MAX_TEXTURE = 4096;
/** Obergrenzen für Listen in der Datei; echte Möbel bleiben weit darunter. */
const MAX_ITEMS = 10_000, MAX_IMAGES = 32;
const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
/** Zulässige Abweichung von Maßen und Nullpunkt in Metern. */
const TOLERANCE = 0.01, ORIGIN = 0.005;
/** Erweiterungen, die der Renderer ohne Zusatzdateien versteht. */
const SUPPORTED = /^(KHR_materials_\w+|KHR_texture_transform|KHR_lights_punctual|EXT_texture_webp)$/;

export interface GlbInfo {
  size: Vec3;
  triangles: number;
  materials: string[];
  warnings: string[];
}

type Mat = number[];
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const multiply = (a: Mat, b: Mat): Mat => Array.from({ length: 16 }, (_, i) => [0, 1, 2, 3].reduce((s, k) => s + a[k * 4 + (i % 4)] * b[Math.floor(i / 4) * 4 + k], 0));

function localMatrix(n: any): Mat {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [a, b, c] = n.scale ?? [1, 1, 1], [t, u, v] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * a, 2 * (x * y + z * w) * a, 2 * (x * z - y * w) * a, 0,
    2 * (x * y - z * w) * b, (1 - 2 * (x * x + z * z)) * b, 2 * (y * z + x * w) * b, 0,
    2 * (x * z + y * w) * c, 2 * (y * z - x * w) * c, (1 - 2 * (x * x + y * y)) * c, 0,
    t, u, v, 1,
  ];
}

const invalid = (message: string, hint?: string) => new CommandError('asset_invalid', message, hint);

function parse(file: Buffer): { json: any; bin: Buffer } {
  if (file.length < 20 || file.readUInt32LE(0) !== 0x46546c67) throw invalid('Die Datei ist keine GLB-Datei.', "In Blender mit export_format='GLB' exportieren.");
  if (file.readUInt32LE(4) !== 2) throw invalid('Nur glTF 2.0 wird unterstützt.');
  if (file.readUInt32LE(8) !== file.length) throw invalid('Die GLB-Datei ist unvollständig oder enthält überzählige Daten.', 'Export wiederholen und erst danach importieren.');
  let json: any = null, bin: Buffer | null = null;
  // Streng nach Spezifikation: zuerst genau ein JSON-, dann höchstens ein BIN-Abschnitt. Sonst könnte der Browser etwas anderes lesen als diese Prüfung.
  for (let at = 12, part = 0; at < file.length; part++) {
    if (at + 8 > file.length) throw invalid('Die GLB-Datei ist beschädigt.');
    const length = file.readUInt32LE(at), type = file.readUInt32LE(at + 4), body = file.subarray(at + 8, at + 8 + length);
    if (body.length < length) throw invalid('Die GLB-Datei ist unvollständig.', 'Export wiederholen und erst danach importieren.');
    if (type !== [0x4e4f534a, 0x004e4942][part]) throw invalid('Die GLB-Datei hat einen unerwarteten Aufbau.', 'Mit den Standardeinstellungen des Blender-Exports erneut exportieren.');
    if (part === 0) {
      try { json = JSON.parse(body.toString('utf8')); } catch { throw invalid('Die GLB-Datei ist beschädigt.'); }
    } else bin = body;
    at += 8 + length;
  }
  if (!json || typeof json !== 'object') throw invalid('Die GLB-Datei ist beschädigt.');
  return { json, bin: bin ?? Buffer.alloc(0) };
}

const whole = (v: unknown, least = 0): v is number => Number.isSafeInteger(v) && (v as number) >= least;

/**
 * Prüft den gesamten Aufbau der Datei, auch Teile, die keine Szene verwendet. Alles Weitere, hier wie im Browser,
 * darf sich danach auf gültige Verweise, Zähler und Datenbereiche verlassen.
 */
function checkStructure(json: any, bin: Buffer) {
  const broken = (what: string) => invalid(`Die GLB-Datei ist beschädigt (${what}).`, 'Mit den Standardeinstellungen des Blender-Exports erneut exportieren.');
  const need = (ok: unknown, what: string) => { if (!ok) throw broken(what); };
  const object = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const list = (name: string, max = MAX_ITEMS): any[] => {
    const v = json[name] ?? [];
    need(Array.isArray(v) && v.length <= max && v.every(object), name);
    return v;
  };
  const numbers = (v: unknown, n: number) => v === undefined || (Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x)));

  const extensions = [json.extensionsUsed ?? [], json.extensionsRequired ?? []];
  need(extensions.every((e) => Array.isArray(e) && e.every((x) => typeof x === 'string')), 'extensions');
  const foreign = [...new Set(extensions.flat() as string[])].filter((e) => !SUPPORTED.test(e));
  if (foreign.length) throw invalid(`Nicht unterstützte Erweiterungen: ${foreign.slice(0, 5).join(', ')}.`, 'Ohne Draco- oder Meshopt-Kompression und ohne Instanzen exportieren.');

  const buffers = list('buffers'), views = list('bufferViews'), accessors = list('accessors'), images = list('images', MAX_IMAGES), textures = list('textures'), materials = list('materials'), meshes = list('meshes'), nodes = list('nodes'), scenes = list('scenes');
  const ref = (v: unknown, target: any[]) => whole(v) && v < target.length;
  if (buffers.some((b) => b.uri !== undefined) || images.some((i) => i.uri !== undefined || i.bufferView === undefined)) throw invalid('Das Modell verweist auf andere Dateien.', "Alles in eine Datei einbetten: export_format='GLB'.");
  need(buffers.length <= 1, 'buffers');
  // Der Browser zeigt nur eine Szene; weitere blieben ungeprüft.
  if (scenes.length > 1 || (json.scene ?? 0) !== 0) throw invalid('Die Datei enthält mehrere Szenen.', 'Nur die Szene mit dem Möbel exportieren: use_active_scene=True.');

  for (const v of views) {
    need(v.buffer === 0 && whole(v.byteOffset ?? 0) && whole(v.byteLength, 1) && (v.byteOffset ?? 0) + v.byteLength <= bin.length, 'bufferViews');
    need(v.byteStride === undefined || (whole(v.byteStride, 4) && v.byteStride <= 252 && v.byteStride % 4 === 0), 'bufferViews');
    need(!v.extensions, 'bufferViews');
  }
  for (const a of accessors) {
    const bytes = COMPONENT_BYTES[a.componentType] * COMPONENTS[a.type], view = ref(a.bufferView, views) ? views[a.bufferView] : null;
    need(view && !a.sparse && bytes > 0 && whole(a.count, 1) && whole(a.byteOffset ?? 0), 'accessors');
    need((view.byteStride ?? bytes) >= bytes && (a.byteOffset ?? 0) + (view.byteStride ?? bytes) * (a.count - 1) + bytes <= view.byteLength, 'accessors');
  }
  for (const i of images) need(ref(i.bufferView, views), 'images');
  for (const t of textures) need((t.source === undefined || ref(t.source, images)) && (t.extensions?.EXT_texture_webp === undefined || ref(t.extensions.EXT_texture_webp.source, images)), 'textures');
  let primitives = 0;
  for (const m of meshes) {
    need(Array.isArray(m.primitives) && m.primitives.every(object), 'meshes');
    need((primitives += m.primitives.length) <= MAX_ITEMS, 'meshes');
    for (const p of m.primitives) {
      need(!p.extensions && whole(p.mode ?? 4) && (p.mode ?? 4) <= 6 && object(p.attributes) && (p.material === undefined || ref(p.material, materials)), 'primitives');
      if (p.mode >= 5) throw invalid('Das Modell enthält Dreiecksstreifen.', 'Als einzelne Dreiecke exportieren, wie es der Blender-Export von sich aus tut.');
      if (p.targets) throw invalid('Das Modell enthält Shape Keys.', 'Vor dem Export anwenden und entfernen.');
      need(ref(p.attributes.POSITION, accessors) && Object.values(p.attributes).every((v) => ref(v, accessors)), 'attributes');
      const position = accessors[p.attributes.POSITION];
      need(position.componentType === 5126 && position.type === 'VEC3' && Object.values(p.attributes).every((v) => accessors[v as number].count === position.count), 'attributes');
      if (p.indices !== undefined) need(ref(p.indices, accessors) && accessors[p.indices].type === 'SCALAR' && [5121, 5123, 5125].includes(accessors[p.indices].componentType), 'indices');
      if ((p.mode ?? 4) === 4) need((accessors[p.indices] ?? position).count % 3 === 0, 'indices');
    }
  }
  for (const n of nodes) {
    need((n.mesh === undefined || ref(n.mesh, meshes)) && (n.children === undefined || (Array.isArray(n.children) && n.children.every((c: unknown) => ref(c, nodes)))), 'nodes');
    need(numbers(n.matrix, 16) && numbers(n.translation, 3) && numbers(n.rotation, 4) && numbers(n.scale, 3), 'nodes');
    need(!n.extensions || (object(n.extensions) && Object.keys(n.extensions).every((e) => e === 'KHR_lights_punctual')), 'nodes');
  }
  for (const s of scenes) need(s.nodes === undefined || (Array.isArray(s.nodes) && s.nodes.every((c: unknown) => ref(c, nodes))), 'scenes');
}

/**
 * Prüft ein Modell vollständig und nennt alle Mängel auf einmal, damit ein Agent sie in einem Durchgang beheben kann.
 * glTF: y nach oben, Vorderseite nach +z. Aus Blender mit "+Y Up" exportiert entspricht das der Vorderseite nach -y.
 */
export async function inspectGlb(file: Buffer, expected: Vec3): Promise<GlbInfo> {
  try {
    return await inspect(file, expected);
  } catch (e) {
    // Was trotz Strukturprüfung nicht lesbar ist, liegt an der Datei, nicht am Server.
    throw e instanceof CommandError ? e : invalid('Die GLB-Datei ist beschädigt.');
  }
}

async function inspect(file: Buffer, expected: Vec3): Promise<GlbInfo> {
  if (file.length > MAX_BYTES) throw invalid(`Die Datei ist ${round(file.length / 1e6, 1)} MB groß, erlaubt sind ${MAX_BYTES / 1e6} MB.`, 'Texturen verkleinern oder als JPEG einbetten.');
  const { json, bin } = parse(file), problems: string[] = [], warnings: string[] = [];
  checkStructure(json, bin);
  if (json.skins?.length) problems.push('Das Modell enthält ein Skelett (Armature). Vor dem Export anwenden und entfernen.');
  if (json.animations?.length) warnings.push('Animationen werden nicht abgespielt.');
  if (json.extensions?.KHR_lights_punctual || json.cameras?.length) warnings.push('Lichter und Kameras im Modell werden nicht verwendet.');

  // Hülle aus den tatsächlichen Eckpunkten, nicht aus gedrehten Hüllquadern.
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], used = new Set<number>();
  let triangles = 0, vertices = 0;
  const reached = new Set<number>();
  let drawn = 0;
  const flaws = { material: new Set<string>(), normal: new Set<string>(), uv: new Set<string>(), mode: new Set<string>() };
  const textured = (m: any) => m && (m.pbrMetallicRoughness?.baseColorTexture || m.pbrMetallicRoughness?.metallicRoughnessTexture || m.normalTexture);
  const visit = (index: number, parent: Mat, depth: number) => {
    const node = json.nodes[index];
    // Jeder Knoten darf nur einmal vorkommen; sonst wüchse der Aufwand mit der Tiefe exponentiell.
    if (depth > 64 || reached.has(index)) throw invalid('Die Objekthierarchie der GLB-Datei ist beschädigt.');
    reached.add(index);
    const m = multiply(parent, localMatrix(node)), mesh = json.meshes?.[node.mesh], name = String(node.name ?? mesh?.name ?? `Objekt ${index}`);
    for (const p of mesh?.primitives ?? []) {
      const mode = p.mode ?? 4, a = json.accessors[p.attributes.POSITION], view = json.bufferViews[a.bufferView];
      // Dasselbe Netz darf mehrfach vorkommen; begrenzt wird, was insgesamt gezeichnet wird, und zwar vor dem Lesen.
      if (++drawn > MAX_ITEMS) throw invalid(`Das Modell besteht aus mehr als ${MAX_ITEMS} Einzelteilen.`, 'Bauteile mit gleichem Material zusammenfassen.');
      if (mode < 4) { flaws.mode.add(name); continue; }
      const x = json.accessors[p.indices], corners = x?.count ?? a.count;
      triangles += corners / 3;
      vertices += a.count;
      if (triangles > MAX_TRIANGLES || vertices > MAX_TRIANGLES * 3) throw invalid(`Das Modell hat mehr als ${MAX_TRIANGLES} Dreiecke.`, 'Weniger Segmente bei Rundungen verwenden.');
      if (x) {
        const v = json.bufferViews[x.bufferView], bytes = COMPONENT_BYTES[x.componentType], from = (v.byteOffset ?? 0) + (x.byteOffset ?? 0), step = v.byteStride ?? bytes;
        for (let i = 0; i < x.count; i++) if (bin.readUIntLE(from + i * step, bytes) >= a.count) throw invalid(`"${name}" hat keine lesbaren Flächen.`);
      }
      const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = view.byteStride ?? 12;
      for (let i = 0; i < a.count; i++) {
        const o = start + i * stride, x = bin.readFloatLE(o), y = bin.readFloatLE(o + 4), z = bin.readFloatLE(o + 8);
        for (let k = 0; k < 3; k++) {
          const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
      const material = json.materials?.[p.material];
      if (material) used.add(p.material); else flaws.material.add(name);
      if (p.attributes.NORMAL === undefined) flaws.normal.add(name);
      if (textured(material) && p.attributes.TEXCOORD_0 === undefined) flaws.uv.add(name);
    }
    for (const c of node.children ?? []) visit(c, m, depth + 1);
  };
  for (const n of json.scenes?.[0]?.nodes ?? []) visit(n, IDENTITY, 0);
  if (!triangles || ![...min, ...max].every(Number.isFinite)) throw invalid('Das Modell enthält keine Flächen.', 'Prüfen, ob beim Export alle Objekte sichtbar bzw. ausgewählt waren.');

  const names = (s: Set<string>) => [...s].slice(0, 5).map((x) => `"${x}"`).join(', ') + (s.size > 5 ? ` und ${s.size - 5} weitere` : '');
  if (flaws.material.size) problems.push(`Ohne Material: ${names(flaws.material)}.`);
  if (flaws.normal.size) problems.push(`Ohne Normalen: ${names(flaws.normal)}. Mit export_normals=True exportieren.`);
  if (flaws.uv.size) problems.push(`Textur, aber keine UV-Koordinaten: ${names(flaws.uv)}.`);
  if (flaws.mode.size) warnings.push(`Linien und Punkte werden nicht dargestellt: ${names(flaws.mode)}.`);

  // Breite, Tiefe, Höhe wie in Blender: x, y, z.
  const size = [max[0] - min[0], max[2] - min[2], max[1] - min[1]] as Vec3, cm = (v: number) => `${round(v * 100, 1)} cm`;
  const off = size.map((v, i) => Math.abs(v - expected[i])), fits = (a: Vec3) => a.every((v, i) => Math.abs(v - expected[i]) <= TOLERANCE);
  if (off.some((v) => v > TOLERANCE)) {
    const ratio = size[2] / expected[2], turned = fits([size[1], size[0], size[2]]) && !fits(size);
    const why = turned ? 'Das Modell ist um 90° gedreht: Die Breite muss entlang x liegen, die Vorderseite nach -y zeigen.'
      : [0.01, 100, 1000, 0.001].some((k) => size.every((v, i) => Math.abs(v / expected[i] / k - 1) < 0.02)) ? `Falsche Einheit: Das Modell ist um den Faktor ${round(ratio, 3)} zu ${ratio > 1 ? 'groß' : 'klein'}. 1 Einheit = 1 Meter.`
      : 'Bauteile auf die echten Maße bringen, nicht das ganze Modell strecken. Gemeint sind die Gesamtmaße einschließlich Griffen und Füßen.';
    problems.push(`Maße (Breite × Tiefe × Höhe): Modell ${size.map(cm).join(' × ')}, angegeben ${expected.map(cm).join(' × ')}. ${why}`);
  } else {
    // Nur sinnvoll, wenn das Modell sonst stimmt.
    const x = (min[0] + max[0]) / 2;
    if (Math.abs(min[1]) > ORIGIN) problems.push(`Die Unterkante liegt bei z = ${cm(min[1])} statt 0.`);
    if (Math.abs(min[2]) > ORIGIN) problems.push(`Die Rückseite liegt in Blender bei y = ${cm(-min[2])} statt 0; das Möbel muss sich nach -y erstrecken.`);
    if (Math.abs(x) > ORIGIN) problems.push(`Die Mitte liegt bei x = ${cm(x)} statt 0.`);
  }

  for (const [i, image] of (json.images ?? []).entries()) {
    const v = json.bufferViews?.[image.bufferView], label = image.name ?? `Bild ${i + 1}`;
    try {
      const { width = 0, height = 0 } = await sharp(bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength)).metadata();
      if (Math.max(width, height) > MAX_TEXTURE) problems.push(`Textur "${label}" ist ${width} × ${height} Pixel groß, erlaubt sind ${MAX_TEXTURE}.`);
    } catch {
      problems.push(`Textur "${label}" ist nicht lesbar. Als PNG oder JPEG einbetten.`);
    }
  }
  const materials = [...used].map((i) => String(json.materials[i].name ?? `Material ${i + 1}`));
  if (materials.some((m) => /^Material(\.\d+| \d+)?$/.test(m))) warnings.push('Materialien sprechend benennen, z. B. "Eiche furniert" oder "Griff Edelstahl".');
  if (problems.length) throw invalid(`Das Modell hat ${problems.length === 1 ? 'einen Mangel' : `${problems.length} Mängel`}: ${problems.join(' ')}`, 'Im Blender-Skript beheben, erneut exportieren und import_asset wiederholen. Einzelheiten: get_asset_guide.');
  return { size: size.map((v) => round(v, 4)) as Vec3, triangles: Math.round(triangles), materials, warnings };
}

import sharp from 'sharp';
import { CommandError } from '../shared/commands.ts';
import type { Vec3 } from '../shared/model.ts';
import { round } from '../shared/geometry.ts';

export const MAX_BYTES = 60_000_000, MAX_TRIANGLES = 500_000, MAX_TEXTURE = 4096;
/** Zulässige Abweichung von Maßen und Nullpunkt in Metern. */
const TOLERANCE = 0.01, ORIGIN = 0.005;
/** Erweiterungen, die der Renderer ohne Zusatzdateien versteht. */
const SUPPORTED = /^(KHR_materials_\w+|KHR_texture_transform|EXT_texture_webp)$/;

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
  let json: any = null, bin: Buffer = Buffer.alloc(0);
  for (let at = 12; at + 8 <= file.length; ) {
    const length = file.readUInt32LE(at), type = file.readUInt32LE(at + 4), body = file.subarray(at + 8, at + 8 + length);
    if (body.length < length) throw invalid('Die GLB-Datei ist unvollständig.', 'Export wiederholen und erst danach importieren.');
    if (type === 0x4e4f534a) {
      try { json = JSON.parse(body.toString('utf8')); } catch { throw invalid('Die GLB-Datei ist beschädigt.'); }
    } else if (type === 0x004e4942) bin = body;
    at += 8 + length;
  }
  if (!json) throw invalid('Die GLB-Datei ist beschädigt.');
  return { json, bin };
}

/**
 * Prüft ein Modell vollständig und nennt alle Mängel auf einmal, damit ein Agent sie in einem Durchgang beheben kann.
 * glTF: y nach oben, Vorderseite nach +z. Aus Blender mit "+Y Up" exportiert entspricht das der Vorderseite nach -y.
 */
export async function inspectGlb(file: Buffer, expected: Vec3): Promise<GlbInfo> {
  if (file.length > MAX_BYTES) throw invalid(`Die Datei ist ${round(file.length / 1e6, 1)} MB groß, erlaubt sind ${MAX_BYTES / 1e6} MB.`, 'Texturen verkleinern oder als JPEG einbetten.');
  const { json, bin } = parse(file), problems: string[] = [], warnings: string[] = [];
  const extensions = ((json.extensionsRequired ?? []) as string[]).filter((e) => !SUPPORTED.test(e));
  if (extensions.length) throw invalid(`Nicht unterstützte Erweiterungen: ${extensions.join(', ')}.`, 'Ohne Draco- oder Meshopt-Kompression exportieren.');
  if ((json.buffers ?? []).some((b: any) => b.uri) || (json.images ?? []).some((i: any) => i.bufferView === undefined)) throw invalid('Das Modell verweist auf andere Dateien.', "Alles in eine Datei einbetten: export_format='GLB'.");
  if (json.skins?.length) problems.push('Das Modell enthält ein Skelett (Armature). Vor dem Export anwenden und entfernen.');
  if (json.animations?.length) warnings.push('Animationen werden nicht abgespielt.');
  if (json.extensions?.KHR_lights_punctual || json.cameras?.length) warnings.push('Lichter und Kameras im Modell werden nicht verwendet.');

  // Hülle aus den tatsächlichen Eckpunkten, nicht aus gedrehten Hüllquadern.
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity], used = new Set<number>();
  let triangles = 0;
  const flaws = { material: new Set<string>(), normal: new Set<string>(), uv: new Set<string>(), mode: new Set<string>() };
  const textured = (m: any) => m && (m.pbrMetallicRoughness?.baseColorTexture || m.pbrMetallicRoughness?.metallicRoughnessTexture || m.normalTexture);
  const visit = (index: number, parent: Mat, depth: number) => {
    const node = json.nodes?.[index];
    if (!node || depth > 64) throw invalid('Die Objekthierarchie der GLB-Datei ist beschädigt.');
    const m = multiply(parent, localMatrix(node)), mesh = json.meshes?.[node.mesh], name = String(node.name ?? mesh?.name ?? `Objekt ${index}`);
    for (const p of mesh?.primitives ?? []) {
      const a = json.accessors?.[p.attributes?.POSITION], view = json.bufferViews?.[a?.bufferView];
      if ((p.mode ?? 4) !== 4) { flaws.mode.add(name); continue; }
      if (!a || !view || a.componentType !== 5126 || a.type !== 'VEC3' || a.sparse) throw invalid(`"${name}" hat keine lesbaren Eckpunkte.`, 'Mit den Standardeinstellungen des Blender-Exports erneut exportieren.');
      const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0), stride = view.byteStride ?? 12;
      if (start + stride * (a.count - 1) + 12 > bin.length) throw invalid('Die GLB-Datei ist beschädigt.');
      for (let i = 0; i < a.count; i++) {
        const o = start + i * stride, x = bin.readFloatLE(o), y = bin.readFloatLE(o + 4), z = bin.readFloatLE(o + 8);
        for (let k = 0; k < 3; k++) {
          const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
          if (v < min[k]) min[k] = v;
          if (v > max[k]) max[k] = v;
        }
      }
      triangles += (p.indices === undefined ? a.count : json.accessors[p.indices]?.count ?? 0) / 3;
      const material = json.materials?.[p.material];
      if (material) used.add(p.material); else flaws.material.add(name);
      if (p.attributes.NORMAL === undefined) flaws.normal.add(name);
      if (textured(material) && p.attributes.TEXCOORD_0 === undefined) flaws.uv.add(name);
    }
    for (const c of node.children ?? []) visit(c, m, depth + 1);
  };
  for (const n of json.scenes?.[json.scene ?? 0]?.nodes ?? []) visit(n, IDENTITY, 0);
  if (!triangles || ![...min, ...max].every(Number.isFinite)) throw invalid('Das Modell enthält keine Flächen.', 'Prüfen, ob beim Export alle Objekte sichtbar bzw. ausgewählt waren.');

  const names = (s: Set<string>) => [...s].slice(0, 5).map((x) => `"${x}"`).join(', ') + (s.size > 5 ? ` und ${s.size - 5} weitere` : '');
  if (flaws.material.size) problems.push(`Ohne Material: ${names(flaws.material)}.`);
  if (flaws.normal.size) problems.push(`Ohne Normalen: ${names(flaws.normal)}. Mit export_normals=True exportieren.`);
  if (flaws.uv.size) problems.push(`Textur, aber keine UV-Koordinaten: ${names(flaws.uv)}.`);
  if (flaws.mode.size) warnings.push(`Linien und Punkte werden nicht dargestellt: ${names(flaws.mode)}.`);
  if (triangles > MAX_TRIANGLES) problems.push(`${Math.round(triangles)} Dreiecke, erlaubt sind ${MAX_TRIANGLES}. Weniger Segmente bei Rundungen verwenden.`);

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

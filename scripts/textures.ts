/**
 * Erzeugt alle Oberflächen (Farbe, Normalen, Rauheit) kachelbar in public/textures.
 * Ausnahme sind Fliesen: Ihr Format ist einstellbar, src/render/tileTexture.ts berechnet sie im Browser.
 * Höhen sind in Metern angegeben, damit das Relief dem realen Maßstab entspricht.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { ROUGHNESS_MEAN, TEXTURE_MEAN } from '../shared/materials.ts';

const OUT = path.resolve(import.meta.dir, '../public/textures');
const TAU = Math.PI * 2;
const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };
const mod = (a: number, n: number) => ((a % n) + n) % n;

function hash(x: number, y: number, s = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Gradientenrauschen, -1 bis 1. px, py = Periode in Gitterzellen (0 = nicht periodisch). */
function noise(x: number, y: number, px = 0, py = px, seed = 0): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const g = (i: number, j: number) => {
    const a = hash(px ? mod(x0 + i, px) : x0 + i, py ? mod(y0 + j, py) : y0 + j, seed) * TAU;
    return Math.cos(a) * (fx - i) + Math.sin(a) * (fy - j);
  };
  return lerp(lerp(g(0, 0), g(1, 0), u), lerp(g(0, 1), g(1, 1), u), v) * 1.5;
}

function fbm(x: number, y: number, p: number, octaves: number, seed = 0, gain = 0.5): number {
  let a = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) {
    s += a * noise(x, y, p, p, seed + i);
    n += a; a *= gain; x *= 2; y *= 2; p *= 2;
  }
  return s / n;
}

interface Px { r: number; g: number; b: number; h: number; rough: number }
/** Farbe in linearen Werten, h in Metern, rough 0 bis 1. (x, y) in Metern. */
type Shader = (x: number, y: number, o: Px) => void;

const toSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

async function bake(name: string, size: number, tile: number, shader: Shader, opt: { absolute?: boolean; relief?: (h: Float32Array, size: number) => void } = {}) {
  const t0 = performance.now(), n = size * size;
  const rgb = new Float32Array(n * 3), h = new Float32Array(n), rough = new Float32Array(n), o: Px = { r: 1, g: 1, b: 1, h: 0, rough: 0.8 };
  for (let j = 0, i = 0; j < size; j++)
    for (let k = 0; k < size; k++, i++) {
      o.r = o.g = o.b = 1; o.h = 0; o.rough = 0.8;
      shader(((k + 0.5) / size) * tile, ((j + 0.5) / size) * tile, o);
      rgb[i * 3] = o.r; rgb[i * 3 + 1] = o.g; rgb[i * 3 + 2] = o.b; h[i] = o.h; rough[i] = o.rough;
    }
  opt.relief?.(h, size);
  let lum = 0, rm = 0;
  for (let i = 0; i < n; i++) { lum += 0.2126 * rgb[i * 3] + 0.7152 * rgb[i * 3 + 1] + 0.0722 * rgb[i * 3 + 2]; rm += rough[i]; }
  const gain = opt.absolute ? 1 : TEXTURE_MEAN / (lum / n), rg = ROUGHNESS_MEAN / (rm / n), px = tile / size;
  const color = Buffer.alloc(n * 3), normal = Buffer.alloc(n * 3), r8 = Buffer.alloc(n);
  for (let j = 0, i = 0; j < size; j++)
    for (let k = 0; k < size; k++, i++) {
      for (let c = 0; c < 3; c++) color[i * 3 + c] = Math.round(toSrgb(clamp(rgb[i * 3 + c] * gain)) * 255);
      r8[i] = Math.round(clamp(rough[i] * rg) * 255);
      const dx = (h[j * size + ((k + 1) % size)] - h[j * size + ((k + size - 1) % size)]) / (2 * px);
      const dy = (h[((j + 1) % size) * size + k] - h[((j + size - 1) % size) * size + k]) / (2 * px);
      const l = 1 / Math.hypot(dx, dy, 1);
      normal[i * 3] = Math.round((-dx * l * 0.5 + 0.5) * 255);
      // Bildzeilen laufen nach unten, v nach oben.
      normal[i * 3 + 1] = Math.round((dy * l * 0.5 + 0.5) * 255);
      normal[i * 3 + 2] = Math.round((l * 0.5 + 0.5) * 255);
    }
  const raw = (channels: 1 | 3) => ({ raw: { width: size, height: size, channels } });
  await Promise.all([
    sharp(color, raw(3)).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toFile(path.join(OUT, `${name}_color.jpg`)),
    sharp(normal, raw(3)).jpeg({ quality: 92, chromaSubsampling: '4:4:4' }).toFile(path.join(OUT, `${name}_normal.jpg`)),
    sharp(r8, raw(1)).jpeg({ quality: 88 }).toFile(path.join(OUT, `${name}_rough.jpg`)),
  ]);
  console.log(`${name.padEnd(14)} ${size}px ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

/** Holz eines einzelnen Bretts. u entlang, v quer zur Faser, in Metern. */
function wood(u: number, v: number, seed: number, o: Px) {
  const r1 = hash(seed, 1), r2 = hash(seed, 2), r3 = hash(seed, 3), r4 = hash(seed, 4), ox = r1 * 57, oy = r2 * 91;
  // Schnitt durch einen Stamm: Jahrringe als Abstand zur leicht gekrümmten Markachse.
  const wander = noise(u * 0.55 + ox, oy, 0, 0, 7) * 0.05 + noise(u * 1.7 + ox, oy, 0, 0, 8) * 0.012;
  const across = v + wander + (r3 - 0.5) * 0.16, depth = 0.015 + r4 * 0.07 + u * (r2 - 0.5) * 0.045 + noise(u * 0.9 + ox, v * 5 + oy, 0, 0, 9) * 0.008;
  const ring = Math.hypot(across, depth) * lerp(130, 210, r1) + noise(u * 3 + ox, v * 40 + oy, 0, 0, 10) * 0.18;
  const f = ring - Math.floor(ring), width = 0.6 + 0.4 * hash(Math.floor(ring), seed, 5);
  const late = smooth(0.35, 0.92, f) * (1 - smooth(0.94, 1, f)) * width;
  const fibre = noise(u * 9 + ox, v * 1100 + oy, 0, 0, 11) * 0.5 + noise(u * 22 + ox, v * 520 + oy, 0, 0, 12) * 0.5;
  const pore = smooth(0.32, 0.75, noise(u * 38 + ox, v * 800 + oy, 0, 0, 13)) * (0.35 + 0.65 * (1 - late));
  const ray = smooth(0.45, 0.8, noise(u * 60 + ox, v * 55 + oy, 0, 0, 14)) * 0.05;
  const blotch = noise(u * 1.3 + ox, v * 7 + oy, 0, 0, 15) * 0.07;
  const tone = (0.86 + (hash(seed, 6) - 0.5) * 0.2) * (1 + blotch) * (1 - late * 0.3) * (1 + fibre * 0.13) * (1 - pore * 0.33) + ray;
  const t = clamp(tone, 0.12, 1.3), warm = (hash(seed, 7) - 0.5) * 0.03;
  o.r = t ** 0.86 * (1 + warm); o.g = t; o.b = t ** 1.2 * (1 - warm);
  o.h = -pore * 0.00005 - late * 0.000012 + fibre * 0.000008;
  o.rough = 0.8 + pore * 0.13 - late * 0.05 + noise(u * 3 + ox, v * 9 + oy, 0, 0, 16) * 0.04;
}

/** Kantenprofil: d = Abstand zur Brettkante. Dunkle V-Fuge mit gebrochener Kante. */
function joint(d: number, bevel: number, depth: number, o: Px, dark = 0.25) {
  if (d >= bevel) return;
  const t = 1 - d / bevel;
  o.h -= t * depth;
  const k = lerp(1, dark, smooth(0.55, 1, t));
  o.r *= k; o.g *= k; o.b *= k;
  o.rough = lerp(o.rough, 0.95, t);
}

const PLANK_W = 0.2, PLANK_L = 2.4;
const planks: Shader = (x, y, o) => {
  const row = Math.floor(y / PLANK_W), v = y - row * PLANK_W, x0 = mod(x - hash(row, 77) * PLANK_L, 4.8), col = Math.floor(x0 / PLANK_L), u = x0 - col * PLANK_L;
  wood(u, v - PLANK_W / 2, row * 31 + col * 7 + 3, o);
  joint(Math.min(v, PLANK_W - v, u, PLANK_L - u), 0.0016, 0.0009, o);
};

const SHEET = 0.3, SHEETS = 8;
/** Furnier: Blätter stoßen ohne Fuge aneinander, im Farbton aufeinander abgestimmt. x läuft entlang der Faser. */
const veneer: Shader = (x, y, o) => {
  const T = SHEET * SHEETS, blend = 0.3, row = mod(Math.floor(y / SHEET), SHEETS), seed = row * 37 + 411, v = y - Math.floor(y / SHEET) * SHEET - SHEET / 2;
  const even = 0.86 / (0.86 + (hash(seed, 6) - 0.5) * 0.2);
  wood(x, v, seed, o);
  if (x > T - blend) {
    // Am Ende in den Anfang übergehen, damit die Kachel nahtlos ist.
    const q: Px = { r: 1, g: 1, b: 1, h: 0, rough: 0.8 }, t = smooth(T - blend, T, x);
    wood(x - T, v, seed, q);
    for (const k of ['r', 'g', 'b', 'h', 'rough'] as const) o[k] = lerp(o[k], q[k], t);
  }
  o.r *= even; o.g *= even; o.b *= even;
};

const STAVE = 0.1, RATIO = 6, CELLS = 24;
const herringbone: Shader = (x, y, o) => {
  const i = Math.floor(x / STAVE), j = Math.floor(y / STAVE), fx = x - i * STAVE, fy = y - j * STAVE, k = mod(i - j, 2 * RATIO);
  let u: number, v: number, id: number;
  if (k < RATIO) { u = k * STAVE + fx; v = fy; id = mod(i - k, CELLS) * 100 + j; }
  else { const q = 2 * RATIO - 1 - k; u = q * STAVE + fy; v = fx; id = 5000 + mod(j - q, CELLS) * 100 + i; }
  wood(u, v - STAVE / 2, id, o);
  // Wechselnde Faserrichtung bricht das Licht unterschiedlich.
  const s = k < RATIO ? 1.05 : 0.95;
  o.r *= s; o.g *= s; o.b *= s;
  joint(Math.min(v, STAVE - v, u, RATIO * STAVE - u), 0.0011, 0.0004, o, 0.35);
};

const BOARD = 0.1;
/** Profilholz mit Nut und Feder, Bretter senkrecht. */
const boards = (painted: boolean): Shader => (x, y, o) => {
  const col = Math.floor(x / BOARD), u = x - col * BOARD, d = Math.min(u, BOARD - u);
  if (painted) { const k = 1.2, n = noise((x / k) * 500, (y / k) * 40, 500, 40, 100); o.r = o.g = o.b = 0.96 + n * 0.012; o.h = n * 0.00002; o.rough = 0.8 + n * 0.03; }
  else {
    // Am oberen Rand in den Anfang übergehen, damit die Kachel nahtlos ist.
    const T = 2.4, blend = 0.3, q: Px = { r: 1, g: 1, b: 1, h: 0, rough: 0.8 };
    wood(y, u - BOARD / 2, col * 41 + 907, o);
    if (y > T - blend) {
      const t = smooth(T - blend, T, y);
      wood(y - T, u - BOARD / 2, col * 41 + 907, q);
      for (const c of ['r', 'g', 'b', 'h', 'rough'] as const) o[c] = lerp(o[c], q[c], t);
    }
    // Fichte ist gleichmäßiger als Eiche.
    for (const c of ['r', 'g', 'b'] as const) o[c] = lerp(0.86, o[c], 0.6);
  }
  // Fase zur Fuge und die Fuge selbst, 4 mm breit.
  const chamfer = 1 - smooth(0.002, 0.007, d);
  o.h -= chamfer * 0.0035;
  if (d < 0.002) { o.h -= 0.003; const k = painted ? 0.55 : 0.35; o.r *= k; o.g *= k; o.b *= k; }
};

const STRIP = 0.066, STRIP_L = 0.4;
/** Schiffsboden: drei Stabreihen je Diele, die Dielen dazwischen mit sichtbarer Fuge. */
const strip: Shader = (x, y, o) => {
  const T = 2.4, w = T / 36, row = Math.floor(y / w), v = y - row * w, sx = mod(x - Math.floor(hash(row, 78) * 12) * (STRIP_L / 4), T), col = Math.floor(sx / STRIP_L), u = sx - col * STRIP_L;
  wood(u, (v - w / 2) * (STRIP / w), row * 29 + col * 13 + 1201, o);
  joint(Math.min(v, w - v, u, STRIP_L - u), 0.0006, 0.0001, o, 0.6);
  joint(row % 3 === 0 ? v : row % 3 === 2 ? w - v : 1, 0.0013, 0.0006, o, 0.3);
};

/** Terrazzo: Splitter als Voronoi-Zellen verschiedener Größe in Zementgrund. */
const CHIPS = [[0.72, 0.68, 0.62], [0.95, 0.94, 0.91], [0.42, 0.4, 0.38], [0.66, 0.5, 0.4], [0.88, 0.8, 0.68], [0.55, 0.57, 0.56]];
const terrazzo: Shader = (x, y, o) => {
  const T = 1.2, base = fbm((x / T) * 40, (y / T) * 40, 40, 3, 110);
  o.r = o.g = o.b = 0.8 + base * 0.04; o.rough = 0.85;
  for (const [cells, share, seed] of [[50, 0.55, 1], [120, 0.5, 2], [300, 0.45, 3]] as const) {
    const px = (x / T) * cells, py = (y / T) * cells, i = Math.floor(px), j = Math.floor(py);
    let d1 = 9, d2 = 9, id = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
      const gx = mod(i + a, cells), gy = mod(j + b, cells), d = Math.hypot(i + a + 0.15 + 0.7 * hash(gx, gy, seed) - px, j + b + 0.15 + 0.7 * hash(gx, gy, seed + 10) - py);
      if (d < d1) { d2 = d1; d1 = d; id = gy * cells + gx; } else if (d < d2) d2 = d;
    }
    if (hash(id, 5, seed) > share) continue;
    const c = CHIPS[Math.floor(hash(id, 6, seed) * CHIPS.length)], t = smooth(0.16, 0.22, d2 - d1), k = 0.9 + hash(id, 7, seed) * 0.2 + base * 0.08;
    o.r = lerp(o.r, c[0] * k, t); o.g = lerp(o.g, c[1] * k, t); o.b = lerp(o.b, c[2] * k, t);
    o.rough = lerp(o.rough, 0.75, t);
    if (t > 0.5) break;
  }
};

const linoleum: Shader = (x, y, o) => {
  // Kurze Schlieren längs der Bahn, in zwei Größen.
  const k = 1.6, a = noise((x / k) * 24, (y / k) * 110, 24, 110, 120), b = noise((x / k) * 60, (y / k) * 260, 60, 260, 121), c = noise((x / k) * 640, (y / k) * 640, 640, 640, 122);
  const t = 0.9 + a * 0.1 + b * 0.09 + c * 0.03;
  o.r = t * (1 + b * 0.02); o.g = t; o.b = t * (1 - b * 0.02);
  o.h = c * 0.00003;
  o.rough = 0.8 + a * 0.03;
};

const plasterFine: Shader = (x, y, o) => {
  const k = 1.6, a = noise((x / k) * 1000, (y / k) * 1000, 1000, 1000, 130), b = noise((x / k) * 420, (y / k) * 420, 420, 420, 131), c = fbm((x / k) * 5, (y / k) * 5, 5, 5, 132), s = noise((x / k) * 18, (y / k) * 30, 18, 30, 133);
  o.h = a * 0.00012 + b * 0.00014 + s * 0.0004;
  o.r = o.g = o.b = 0.95 + c * 0.07 + a * 0.02;
  o.rough = 0.8;
};

const brickBody = (x: number, y: number, o: Px, painted: boolean) => {
  const H = 1 / 12, W = 0.25, G = 0.01, row = Math.floor(y / H), sx = mod(x - (row % 2) * (W / 2), 1), col = Math.floor(sx / W), id = row * 17 + col * 5 + 1;
  const wob = noise(x * 90, y * 90, 90, 90, 41) * 0.0012, u = sx - col * W, v = y - row * H;
  const d = Math.min(u, W - u, v, H - v) - G / 2 + wob, grain = fbm(x * 180, y * 180, 180, 3, 42), big = fbm(x * 24, y * 24, 24, 3, 46);
  const edge = smooth(-0.0005, 0.0035, d);
  const face = grain * 0.00035 + big * 0.0006 + (hash(id, 1) - 0.5) * 0.0015;
  o.h = lerp(-0.004 + grain * 0.0004, face, edge);
  if (painted) { const t = 0.93 + big * 0.03 - (1 - edge) * 0.05; o.r = o.g = o.b = t; o.h *= 0.75; o.rough = 0.8 + grain * 0.05; return; }
  const m = 0.42 + grain * 0.08, tone = 0.75 + hash(id, 2) * 0.5 + big * 0.35 + grain * 0.18, burn = smooth(0.72, 1, hash(id, 3)) * 0.5;
  o.r = lerp(m, 0.36 * tone * (1 - burn * 0.6), edge); o.g = lerp(m * 0.97, 0.118 * tone * (1 - burn * 0.25), edge); o.b = lerp(m * 0.9, 0.07 * tone, edge);
  o.rough = 0.85 + grain * 0.1;
};

const concrete: Shader = (x, y, o) => {
  const c = fbm(x / 2.4 * 3, y / 2.4 * 3, 3, 6, 50, 0.55), s = noise((x / 2.4) * 900, (y / 2.4) * 900, 900, 900, 57), m = fbm((x / 2.4) * 14, (y / 2.4) * 14, 14, 4, 58);
  const t = 0.85 + c * 0.22 + m * 0.08 + s * 0.03;
  o.r = t * 1.005; o.g = t; o.b = t * 0.99;
  o.h = m * 0.0004 + s * 0.00003;
  o.rough = 0.8 + c * 0.12 + s * 0.05;
};

/** Stempelt kleine Erhebungen oder Poren kachelbar in die Höhenkarte. */
function stamps(count: number, tileM: number, radius: [number, number], height: [number, number], stretch: number, seed: number) {
  return (h: Float32Array, size: number) => {
    const s = size / tileM;
    for (let i = 0; i < count; i++) {
      const cx = hash(i, 1, seed) * size, cy = hash(i, 2, seed) * size, a = hash(i, 3, seed) * TAU, r = lerp(radius[0], radius[1], hash(i, 4, seed) ** 2) * s, l = r * (1 + hash(i, 5, seed) * stretch), amp = lerp(height[0], height[1], hash(i, 6, seed)), R = Math.ceil(l + 2), ca = Math.cos(a), sa = Math.sin(a);
      for (let y = -R; y <= R; y++)
        for (let x = -R; x <= R; x++) {
          const p = (x * ca + y * sa) / l, q = (-x * sa + y * ca) / r, d = p * p + q * q;
          if (d < 1) h[mod(Math.floor(cy) + y, size) * size + mod(Math.floor(cx) + x, size)] += amp * (1 - d) ** 0.7;
        }
    }
  };
}

const paint = (amp: number, scale: number, tileM: number): Shader => (x, y, o) => {
  const p = Math.round(scale * tileM), a = noise((x / tileM) * p, (y / tileM) * p, p, p, 60), b = noise((x / tileM) * p * 2, (y / tileM) * p * 2, p * 2, p * 2, 61);
  o.h = (a * 0.6 + b * 0.4) * amp;
  o.r = o.g = o.b = 1 + a * 0.004;
  o.rough = 0.8 + b * 0.02;
};

const plaster: Shader = (x, y, o) => {
  const k = 0.8, a = noise((x / k) * 260, (y / k) * 260, 260, 260, 70), b = noise((x / k) * 480, (y / k) * 480, 480, 480, 71), c = fbm((x / k) * 12, (y / k) * 12, 12, 3, 72);
  const g = smooth(-0.25, 0.55, a) + b * 0.25;
  o.h = g * 0.0009 + c * 0.0004;
  o.r = o.g = o.b = 0.93 + (g - 0.5) * 0.07 + c * 0.02;
  o.rough = 0.8;
};

const carpet: Shader = (x, y, o) => {
  const k = 0.6, a = noise((x / k) * 230, (y / k) * 230, 230, 230, 80), b = noise((x / k) * 420, (y / k) * 420, 420, 420, 81), c = fbm((x / k) * 6, (y / k) * 6, 6, 4, 82), g = a * 0.6 + b * 0.5;
  o.h = g * 0.0013;
  o.r = o.g = o.b = clamp(0.8 + g * 0.42 + c * 0.1, 0.1, 1.3);
  o.rough = 0.8;
};

await fs.mkdir(OUT, { recursive: true });
const only = process.argv.slice(2);
const jobs: [string, () => Promise<void>][] = [
  ['roller', () => bake('roller', 1024, 0.6, paint(0.00012, 300, 0.6))],
  ['woodchip', () => bake('woodchip', 1024, 0.8, paint(0.00006, 260, 0.8), { relief: stamps(5200, 0.8, [0.0012, 0.0042], [0.0002, 0.0007], 1.6, 90) })],
  ['plaster', () => bake('plaster', 1024, 0.8, plaster)],
  ['concrete', () => bake('concrete', 2048, 2.4, concrete, { relief: stamps(900, 2.4, [0.0012, 0.006], [-0.0012, -0.0004], 0.4, 91) })],
  ['brick', () => bake('brick', 2048, 1, (x, y, o) => brickBody(x, y, o, false), { absolute: true })],
  ['brick-painted', () => bake('brick-painted', 2048, 1, (x, y, o) => brickBody(x, y, o, true))],
  ['plaster-fine', () => bake('plaster-fine', 2048, 1.6, plasterFine)],
  ['boards', () => bake('boards', 2048, 2.4, boards(false))],
  ['boards-painted', () => bake('boards-painted', 1024, 1.2, boards(true))],
  ['strip', () => bake('strip', 2048, 2.4, strip)],
  ['terrazzo', () => bake('terrazzo', 2048, 1.2, terrazzo)],
  ['linoleum', () => bake('linoleum', 2048, 1.6, linoleum)],
  ['planks', () => bake('planks', 4096, 4.8, planks)],
  ['veneer', () => bake('veneer', 4096, SHEET * SHEETS, veneer)],
  ['herringbone', () => bake('herringbone', 2048, 2.4, herringbone)],
  ['carpet', () => bake('carpet', 1024, 0.6, carpet)],
];

const selected = jobs.filter(([name]) => !only.length || only.includes(name));
if (selected.length === 1) await selected[0][1]();
else {
  // Eine Textur je Prozess, ohne den Rechner vollständig auszulasten. Die aufwendigsten zuerst.
  const heavy = ['planks', 'veneer', 'concrete', 'herringbone', 'brick', 'brick-painted', 'strip', 'boards', 'terrazzo'];
  const queue = selected.map(([name]) => name).sort((a, b) => Number(heavy.includes(b)) - Number(heavy.includes(a)) || heavy.indexOf(a) - heavy.indexOf(b));
  const worker = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const code = await Bun.spawn([process.execPath, import.meta.path, name], { stdout: 'inherit', stderr: 'inherit' }).exited;
      if (code) throw new Error(`Textur "${name}" ist fehlgeschlagen (Code ${code}).`);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(5, os.availableParallelism() - 3)) }, worker));
}

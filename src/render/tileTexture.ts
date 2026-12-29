/**
 * Berechnet die Textur eines Fliesenbelags für ein beliebiges Format. Läuft ohne Three.js, damit sie im Worker und
 * in Tests funktioniert. Zeile 0 der Bilder liegt unten, also bei v = 0.
 */
import type { TileLook } from '../../shared/materials.ts';
import type { Tiles } from '../../shared/model.ts';
import { BOND_ROWS } from '../../shared/tiles.ts';

export interface TileRequest { tiles: Tiles; look: TileLook; color: string }
export interface TileMaps {
  /** Bildpunkte. */
  size: [number, number];
  /** Fläche in Metern, nach der sich der Belag wiederholt. */
  span: [number, number];
  /** RGBA: Farbe in sRGB, Normalen, Rauheit im Grünkanal. */
  color: Uint8Array<ArrayBuffer>;
  normal: Uint8Array<ArrayBuffer>;
  rough: Uint8Array<ArrayBuffer>;
}

const GLOSS = { matt: 0.55, satin: 0.3, gloss: 0.1 };
/** Breite der gerundeten Kante und Schwankung von Helligkeit und Neigung je Fliese. */
const LOOKS: Record<TileLook, { bevel: number; tone: number; tilt: number }> = {
  plain: { bevel: 0.0015, tone: 0.02, tilt: 0.0012 },
  mosaic: { bevel: 0.0012, tone: 0.22, tilt: 0.006 },
  stone: { bevel: 0.001, tone: 0.05, tilt: 0.0008 },
  marble: { bevel: 0.0008, tone: 0.02, tilt: 0.0006 },
  cotto: { bevel: 0.003, tone: 0.2, tilt: 0.003 },
  broken: { bevel: 0.0015, tone: 0.16, tilt: 0.006 },
};

const mod = (a: number, n: number) => ((a % n) + n) % n;
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

function hash(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h = Math.imul(h ^ (h >>> 16), 2246822519);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const SRGB = Uint8Array.from({ length: 4097 }, (_, i) => { const v = i / 4096; return Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255); });
const srgb = (v: number) => SRGB[(clamp(v, 0, 1) * 4096 + 0.5) | 0];
/** Hexfarbe in linearen Werten. Kein Baustoff reflektiert mehr als etwa 85 %. */
function linear(hex: string): [number, number, number] {
  const c = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)), k = Math.min(1, 0.85 / Math.max(...c, 1e-6));
  return c.map((v) => v * k) as [number, number, number];
}

/** Kachelbares Rauschen mit Raster F, Werte etwa -1 bis 1. Alle Looks greifen je Fliese an anderer Stelle hinein. */
const F = 512;
function field(value: (x: number, y: number) => number): Float32Array {
  const d = new Float32Array(F * F);
  for (let j = 0, i = 0; j < F; j++) for (let k = 0; k < F; k++, i++) d[i] = value(k / F, j / F);
  return d;
}
function noise(x: number, y: number, p: number, seed: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const g = (i: number, j: number) => { const a = hash(mod(x0 + i, p), mod(y0 + j, p), seed) * Math.PI * 2; return Math.cos(a) * (fx - i) + Math.sin(a) * (fy - j); };
  const a = g(0, 0), b = g(1, 0), c = g(0, 1), d = g(1, 1), t = a + (b - a) * u;
  return (t + (c + (d - c) * u - t) * v) * 1.5;
}
function fbm(x: number, y: number, p: number, octaves: number, seed: number): number {
  let a = 1, s = 0, n = 0;
  for (let i = 0; i < octaves; i++) { s += a * noise(x * p, y * p, p, seed + i); n += a; a *= 0.5; p *= 2; }
  return s / n;
}
const once = <T>(make: () => T) => { let v: T | undefined; return () => (v ??= make()); };
const clouds = once(() => field((x, y) => fbm(x, y, 4, 6, 1)));
const waves = once(() => field((x, y) => fbm(x, y, 8, 2, 20)));
/** Adern: schräge, unregelmäßig gewellte Linien, unterschiedlich kräftig. */
const veins = once(() => field((x, y) => {
  const w = fbm(x, y, 2, 7, 40), fine = fbm(x, y, 9, 4, 47);
  // Ganzzahlige Steigungen, damit sich das Muster wiederholt.
  const line = (p: number, q: number, wave: number, width: number) => Math.exp(-Math.abs(Math.sin(Math.PI * (p * x + q * y + w * wave + fine * 0.12))) / width);
  const power = clamp(fbm(x, y, 3, 3, 60) * 1.8 + 0.4, 0, 1);
  return line(1, 2, 1.5, 0.018) * power + line(1, 2, 1.5, 0.16) * power * 0.35 + line(3, -2, 1.1, 0.012) * (1 - power) * 0.4;
}));
function sample(d: Float32Array, x: number, y: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, i = x0 & (F - 1), k = (x0 + 1) & (F - 1), j = (y0 & (F - 1)) * F, l = ((y0 + 1) & (F - 1)) * F;
  const a = d[j + i] + (d[j + k] - d[j + i]) * fx, b = d[l + i] + (d[l + k] - d[l + i]) * fx;
  return a + (b - a) * fy;
}

/** Größe des Ausschnitts: viele Fliesen für Abwechslung, aber fein genug für die Fugen. */
export function tileSpan(t: Tiles, look: TileLook = 'plain') {
  const grow = look === 'broken' ? SPREAD : 1, w = (t.width + t.joint) * grow, h = (t.height + t.joint) * grow, period = look === 'broken' ? 1 : BOND_ROWS[t.bond];
  // Bei gemaserten Fliesen fällt eine Wiederholung auf: mehr Fläche, notfalls etwas gröber.
  const varied = look === 'marble' || look === 'stone', max = varied ? 2048 : 1536;
  const fine = clamp(Math.max((t.joint || 0.002) / 2.5, varied ? Math.max(4 * w, 3 * h) / max : 0), 0.0004, varied ? 0.0015 : 0.0012);
  const cols = clamp(Math.floor((max * fine) / w + 1e-6), 1, 64), rows = clamp(Math.floor((max * fine) / h / period + 1e-6), 1, 64) * period;
  const span: [number, number] = [cols * w, rows * h];
  return { w, h, cols, rows, period, span, size: span.map((s) => clamp(Math.round(s / fine), 64, max)) as [number, number] };
}

/** Farbtöne der Steinstücke im Verhältnis zur Grundfarbe: Braun, Ocker, Rosé, Rostrot, dunkel, Sand. */
const STONES = [[1, 1, 1], [1.1, 1.2, 0.75], [1.25, 1.2, 1.35], [1, 0.72, 0.7], [0.62, 0.66, 0.72], [1.4, 1.5, 1.35]];

/** Anteil der Stücke, die noch einmal gebrochen sind, und wie viel größer deshalb das Raster ist. */
const SPLIT = 0.35, SPREAD = Math.sqrt(1 + SPLIT);

/**
 * Bruchstücke: Zellen um verschobene Punkte mit unterschiedlichem Gewicht, viele davon mit einer weiteren Bruchlinie.
 * Liefert je Stelle das Stück, den Abstand zu seinem Rand und die Richtung dorthin.
 */
function pieces(cols: number, rows: number, w: number, h: number) {
  const n = cols * rows, px = new Float64Array(n), py = new Float64Array(n), weight = new Float64Array(n), cut = new Float64Array(n * 3), small = Math.min(w, h);
  for (let j = 0, k = 0; j < rows; j++) for (let i = 0; i < cols; i++, k++) {
    px[k] = 0.08 + 0.84 * hash(i, j, 21); py[k] = 0.08 + 0.84 * hash(i, j, 22);
    weight[k] = (hash(i, j, 23) * 0.35 * small) ** 2;
    const t = hash(i, j, 25) * Math.PI;
    cut.set([Math.cos(t), Math.sin(t), hash(i, j, 24) < SPLIT ? (hash(i, j, 26) - 0.5) * 0.25 * small : Infinity], k * 3);
  }
  return (x: number, y: number) => {
    const ci = Math.floor(x / w), cj = Math.floor(y / h);
    let best = Infinity, bi = 0, bj = 0, bx = 0, by = 0, own = 0;
    for (let j = cj - 1; j <= cj + 1; j++) for (let i = ci - 1; i <= ci + 1; i++) {
      const k = mod(j, rows) * cols + mod(i, cols), dx = (i + px[k]) * w - x, dy = (j + py[k]) * h - y, d = dx * dx + dy * dy - weight[k];
      if (d < best) { best = d; bi = i; bj = j; bx = dx; by = dy; own = k; }
    }
    let edge = Infinity, nx = 0, ny = 0;
    for (let j = bj - 2; j <= bj + 2; j++) for (let i = bi - 2; i <= bi + 2; i++) {
      if (i === bi && j === bj) continue;
      const k = mod(j, rows) * cols + mod(i, cols), dx = (i + px[k]) * w - x, dy = (j + py[k]) * h - y, ex = dx - bx, ey = dy - by, l = Math.hypot(ex, ey), d = (dx * dx + dy * dy - weight[k] - best) / (2 * l);
      if (d < edge) { edge = d; nx = ex / l; ny = ey / l; }
    }
    const [c, s, o] = [cut[own * 3], cut[own * 3 + 1], cut[own * 3 + 2]], side = -bx * c - by * s - o, half = side > 0 ? 1 : 0;
    if (Math.abs(side) < edge) { edge = Math.abs(side); nx = half ? -c : c; ny = half ? -s : s; }
    return { id: own * 2 + half, edge, nx, ny };
  };
}

export function tileMaps({ tiles: t, look, color }: TileRequest): TileMaps {
  const { w, h, cols, rows, period, span, size } = tileSpan(t, look), [W, H] = size, n = W * H, px = span[0] / W, py = span[1] / H;
  const out: TileMaps = { size, span, color: new Uint8Array(n * 4), normal: new Uint8Array(n * 4), rough: new Uint8Array(n * 4) };
  const { bevel: wide, tone, tilt } = LOOKS[look], bevel = Math.min(wide, t.width / 6, t.height / 6), body = linear(color), grout = linear(t.jointColor), gloss = GLOSS[t.gloss];
  const cloud = look === 'plain' || look === 'mosaic' ? null : clouds(), vein = look === 'marble' ? veins() : null, wave = t.gloss === 'matt' ? null : waves();
  /** Abfall der gerundeten Kante im Abstand d. */
  const drop = (d: number) => { const q = 1 - Math.max(d, 0) / bevel; return q <= 0 ? 0 : Math.min(2, (0.7 * q) / Math.sqrt(Math.max(1e-4, 1 - q * q))); };
  const broken = look === 'broken' ? pieces(cols, rows, w, h) : null, bendX = Math.max(1, Math.round(span[0] / 0.6)) * F / span[0], bendY = Math.max(1, Math.round(span[1] / 0.6)) * F / span[1];
  const [grainX, grainY] = span.map((v) => (Math.max(1, Math.round((v * 700) / F)) * F) / v);
  // Breite eines Bildpunkts, über die Kante und Fuge ineinander übergehen.
  const soft = Math.max(px, py);

  for (let j = 0, i = 0; j < H; j++) {
    const y = (j + 0.5) * py, row = Math.min(rows - 1, Math.floor(y / h)), v = y - row * h, shift = ((row % period) * w) / period;
    for (let k = 0; k < W; k++, i++) {
      const x = mod((k + 0.5) * px - shift, span[0]), col = Math.min(cols - 1, Math.floor(x / w)), u = x - col * w, piece = broken?.(x + sample(cloud!, x * bendX, y * bendY) * 0.005, y + sample(cloud!, x * bendX + 99, y * bendY + 57) * 0.005), id = piece ? piece.id : row * 131 + col;
      const dl = u, dr = t.width - u, db = v, dt = t.height - v, d = piece ? piece.edge - t.joint * (0.35 + 0.3 * hash(id, 4, 3)) : Math.min(dl, dr, db, dt), cover = t.joint ? clamp(d / soft + 0.5, 0, 1) : 1;
      const a = hash(id, 1, 3), b = hash(id, 2, 3), c = hash(id, 3, 3), o = i * 4;
      let k0 = 1 + (c - 0.5) * 2 * tone, r = body[0], g = body[1], bl = body[2], rough = gloss, sx = 0, sy = 0;
      if (cover > 0) {
        // Bruchstücke liegen quer zum Raster, ihr Ausschnitt muss deshalb über die ganze Fläche durchlaufen.
        const fx = a * F + (piece ? x * grainX : u * 420), fy = b * F + (piece ? y * grainY : v * 420);
        if (cloud) {
          const s = sample(cloud, fx, fy), speck = hash(i, 7, 9) - 0.5;
          k0 *= look === 'marble' ? 1 + s * 0.06 : 1 + s * (broken ? 1.1 : look === 'cotto' ? 0.5 : 0.28) + speck * (look === 'cotto' ? 0.1 : 0.07);
          rough += s * 0.06;
        }
        if (vein) { const s = sample(vein, fx * 0.8, fy * 0.8) * 0.55; r *= 1 - s; g *= 1 - s * 0.98; bl *= 1 - s * 0.94; }
        if (piece) {
          // Im Stein selbst wechselt der Ton in Bändern und Flecken.
          const q = STONES[Math.floor(a * STONES.length)], s = clamp(0.6 + 0.4 * b + sample(cloud!, fy + 200, fx * 2) * 1.6, 0, 1.4);
           r *= 1 + (q[0] - 1) * s; g *= 1 + (q[1] - 1) * s; bl *= 1 + (q[2] - 1) * s;
        }
        // Mosaik und Ton schwanken auch im Farbton.
        else if (tone > 0.1) { const q = (a - 0.5) * tone * 0.8; r *= 1 + q; bl *= 1 - q; }
        sx = (a - 0.5) * 2 * tilt; sy = (b - 0.5) * 2 * tilt;
        if (wave) { const s = sample(wave, fx * 0.6, fy * 0.6); sx += (sample(wave, fx * 0.6 + 2, fy * 0.6) - s) * 0.05; sy += (sample(wave, fx * 0.6, fy * 0.6 + 2) - s) * 0.05; }
        if (d < bevel) { const s = drop(d); if (piece) { sx -= piece.nx * s; sy -= piece.ny * s; } else if (d === dl) sx += s; else if (d === dr) sx -= s; else if (d === db) sy += s; else sy -= s; }
      }
      const speck = 0.94 + hash(i, 8, 9) * 0.12, m = 1 - cover;
      out.color[o] = srgb(r * k0 * cover + grout[0] * speck * m);
      out.color[o + 1] = srgb(g * k0 * cover + grout[1] * speck * m);
      out.color[o + 2] = srgb(bl * k0 * cover + grout[2] * speck * m);
      sx = sx * cover; sy = sy * cover;
      const l = 1 / Math.hypot(sx, sy, 1);
      out.normal[o] = Math.round((-sx * l * 0.5 + 0.5) * 255);
      out.normal[o + 1] = Math.round((-sy * l * 0.5 + 0.5) * 255);
      out.normal[o + 2] = Math.round((l * 0.5 + 0.5) * 255);
      out.rough[o] = out.rough[o + 1] = out.rough[o + 2] = Math.round(clamp(rough * cover + 0.9 * m, 0.04, 1) * 255);
      out.color[o + 3] = out.normal[o + 3] = out.rough[o + 3] = 255;
    }
  }
  return out;
}

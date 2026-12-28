/**
 * Berechneter Himmel als Rundumbild. Einheit: 1 = 5 000 cd/m² bzw. 5 000 lx.
 * Damit bleibt auch die Sonnenscheibe im Wertebereich von Half-Float.
 */
export const LUX_PER_UNIT = 5000;
const SUN_TOP = 25.6; // Beleuchtungsstärke der Sonne außerhalb der Atmosphäre
const SUN_RADIUS = (0.6 * Math.PI) / 180;

export interface SkyRequest { azimuth: number; elevation: number; clouds: number; width: number }
export interface SkyResult {
  width: number;
  height: number;
  /** RGBA-Float mit und ohne Sonnenscheibe. */
  withSun: Uint16Array;
  withoutSun: Uint16Array;
  sun: [number, number, number];
  /** Waagerechte Beleuchtungsstärke durch Himmel und Sonne. */
  ground: [number, number, number];
}

type V3 = [number, number, number];
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a)); return t * t * (3 - 2 * t); };

const RE = 6360e3, RA = 6420e3, HR = 8000, HM = 1200;
const BR: V3 = [5.8e-6, 13.5e-6, 33.1e-6], BO: V3 = [0.65e-6, 1.88e-6, 0.085e-6], BM = 9e-6;

/** Strecke bis zum Rand einer Kugel um den Erdmittelpunkt. */
function exit(oy: number, dy: number, r: number) {
  const b = oy * dy, d = b * b - oy * oy + r * r;
  return d < 0 ? -1 : -b + Math.sqrt(d);
}

function opticalDepth(h: number, mu: number): [number, number, number] | null {
  const oy = RE + h;
  if (mu < 0 && oy * Math.sqrt(1 - mu * mu) < RE) return null;
  const L = exit(oy, mu, RA), n = 10, ds = L / n;
  let r = 0, m = 0, o = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * ds, y = Math.sqrt(oy * oy + t * t + 2 * oy * t * mu) - RE;
    r += Math.exp(-y / HR) * ds; m += Math.exp(-y / HM) * ds; o += Math.max(0, 1 - Math.abs(y - 25000) / 15000) * ds;
  }
  return [r, m, o];
}
const transmit = (d: [number, number, number]): V3 => [0, 1, 2].map((c) => Math.exp(-(BR[c] * d[0] + BM * 1.1 * d[1] + BO[c] * d[2]))) as V3;

function scatter(dir: V3, sun: V3): V3 {
  const mu = dir[0] * sun[0] + dir[1] * sun[1] + dir[2] * sun[2], g = 0.76;
  const pr = (3 / (16 * Math.PI)) * (1 + mu * mu), pm = ((3 / (8 * Math.PI)) * ((1 - g * g) * (1 + mu * mu))) / ((2 + g * g) * (1 + g * g - 2 * g * mu) ** 1.5);
  const oy = RE + 200, L = exit(oy, dir[1], RA), n = 20;
  let dr = 0, dm = 0, dO = 0, prev = 0;
  const out: V3 = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const next = L * ((i + 1) / n) ** 2, ds = next - prev, t = (prev + next) / 2;
    prev = next;
    const x = dir[0] * t, y = oy + dir[1] * t, z = dir[2] * t, r = Math.hypot(x, y, z), h = Math.max(0, r - RE);
    const er = Math.exp(-h / HR) * ds, em = Math.exp(-h / HM) * ds;
    dr += er / 2; dm += em / 2; dO += Math.max(0, 1 - Math.abs(h - 25000) / 15000) * ds;
    const light = opticalDepth(h, (x * sun[0] + y * sun[1] + z * sun[2]) / r);
    if (light) {
      const T = transmit([dr + light[0], dm + light[1], dO + light[2]]);
      for (let c = 0; c < 3; c++) out[c] += T[c] * (BR[c] * pr * er + BM * pm * em);
    }
    dr += er / 2; dm += em / 2;
  }
  // Zuschlag für Mehrfachstreuung, die das Modell nicht enthält.
  return out.map((v) => v * SUN_TOP * 1.35) as V3;
}

function hash(x: number, y: number, z: number) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function value(x: number, y: number, z: number) {
  const a = Math.floor(x), b = Math.floor(y), c = Math.floor(z), s = (t: number) => t * t * (3 - 2 * t), u = s(x - a), v = s(y - b), w = s(z - c);
  const p = (i: number, j: number, k: number) => hash(a + i, b + j, c + k);
  return mix(mix(mix(p(0, 0, 0), p(1, 0, 0), u), mix(p(0, 1, 0), p(1, 1, 0), u), v), mix(mix(p(0, 0, 1), p(1, 0, 1), u), mix(p(0, 1, 1), p(1, 1, 1), u), v), w);
}
function fbm(x: number, y: number, z: number, n: number) {
  let s = 0, a = 0.5;
  for (let i = 0; i < n; i++) { s += a * value(x, y, z); x = x * 2.03 + 11; y = y * 2.03 + 7; z = z * 2.03 + 3; a *= 0.5; }
  return s;
}

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
function half(v: number) {
  f32[0] = clamp(v, 0, 65000);
  const x = u32[0], e = ((x >> 23) & 255) - 112;
  if (e <= 0) return e < -10 ? 0 : ((x & 0x7fffff) | 0x800000) >> (14 - e);
  return (e << 10) | ((x >> 13) & 1023);
}

/** Richtung im Koordinatensystem von Three.js: x = Osten, y = oben, -z = Norden. */
export function sunDirection(azimuth: number, elevation: number): V3 {
  const a = (azimuth * Math.PI) / 180, e = (elevation * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

export function computeSky({ azimuth, elevation, clouds, width }: SkyRequest): SkyResult {
  const height = width / 2, sunDir = sunDirection(azimuth, elevation);
  const depth = opticalDepth(200, sunDir[1]);
  const veil = 1 - smooth(0.25, 0.95, clouds) * 0.985;
  const up = smooth(-0.6, 0.4, elevation);
  const sun = (depth ? transmit(depth).map((v) => v * SUN_TOP * veil * up) : [0, 0, 0]) as V3;

  // Der wolkenlose Himmel ist weich: grob berechnen, dann interpolieren.
  const lw = 96, lh = 48, low = new Float32Array(lw * lh * 3);
  for (let j = 0; j < lh; j++)
    for (let i = 0; i < lw; i++) {
      // Zeilen am Horizont dichter setzen.
      const el = ((j + 0.5) / lh) ** 1.8 * (Math.PI / 2), th = ((i + 0.5) / lw) * Math.PI * 2;
      const c = scatter([Math.cos(th) * Math.cos(el), Math.max(0.002, Math.sin(el)), Math.sin(th) * Math.cos(el)], sunDir);
      low.set(c, (j * lw + i) * 3);
    }
  const clear = (th: number, el: number, out: V3) => {
    const fy = clamp((el / (Math.PI / 2)) ** (1 / 1.8) * lh - 0.5, 0, lh - 1.001), fx = (th / (Math.PI * 2)) * lw - 0.5 + lw;
    const j = Math.floor(fy), i = Math.floor(fx), v = fy - j, u = fx - i, a = (i % lw) * 3, b = ((i + 1) % lw) * 3, r0 = j * lw * 3, r1 = Math.min(lh - 1, j + 1) * lw * 3;
    for (let c = 0; c < 3; c++) out[c] = mix(mix(low[r0 + a + c], low[r0 + b + c], u), mix(low[r1 + a + c], low[r1 + b + c], u), v);
  };

  // Beleuchtungsstärke des klaren Himmels als Grundlage für Wolken und Boden.
  const skyE: V3 = [0, 0, 0], tmp: V3 = [0, 0, 0];
  for (let j = 0; j < 16; j++)
    for (let i = 0; i < 32; i++) {
      const el = ((j + 0.5) / 16) * (Math.PI / 2);
      clear(((i + 0.5) / 32) * Math.PI * 2, el, tmp);
      const w = Math.sin(el) * Math.cos(el) * (Math.PI / 2 / 16) * ((Math.PI * 2) / 32);
      for (let c = 0; c < 3; c++) skyE[c] += tmp[c] * w;
    }
  const night: V3 = [0.00006, 0.00009, 0.00016];
  const sunFlat = depth ? transmit(depth).map((v) => v * SUN_TOP * Math.max(0, sunDir[1]) * up) : [0, 0, 0];
  const grey = skyE.map((v, c) => ((v + sunFlat[c]) * 0.42) / Math.PI);
  const greyL = 0.3 * grey[0] + 0.5 * grey[1] + 0.2 * grey[2];
  const ground = [0, 1, 2].map((c) => skyE[c] * (1 - clouds) + sun[c] * Math.max(0, sunDir[1]) + mix(grey[c], greyL, 0.6) * Math.PI * clouds + night[c] * 3) as V3;

  const n = width * height, a = new Uint16Array(n * 4), b = new Uint16Array(n * 4), one = half(1), rgb: V3 = [0, 0, 0];
  const cosDisc = Math.cos(SUN_RADIUS), discL = sun.map((v) => v / (2 * Math.PI * (1 - cosDisc)));
  // Ferne Baumreihe rund um den Horizont.
  const ridge = new Float32Array(width);
  for (let i = 0; i < width; i++) {
    const th = (i / width) * Math.PI * 2, x = Math.cos(th), z = Math.sin(th);
    ridge[i] = 0.012 + 0.035 * fbm(x * 5 + 9, z * 5 + 9, 1, 3) + 0.012 * fbm(x * 60 + 9, z * 60 + 90, 2, 3);
  }
  for (let j = 0, k = 0; j < height; j++) {
    // Three.js: u = atan2(z, x) / 2π + 0.5, v = 0 unten. Zeile 0 der Daten ist v = 0.
    const el = ((j + 0.5) / height - 0.5) * Math.PI, y = Math.sin(el), ce = Math.cos(el);
    for (let i = 0; i < width; i++, k += 4) {
      const phi = ((i + 0.5) / width - 0.5) * Math.PI * 2, x = Math.cos(phi) * ce, z = Math.sin(phi) * ce, th = phi < 0 ? phi + Math.PI * 2 : phi;
      let disc = 0;
      if (el > 0) {
        clear(th, el, rgb);
        const cosSun = x * sunDir[0] + y * sunDir[1] + z * sunDir[2];
        if (clouds > 0.01) {
          const s = 1.6 / (y + 0.12), f = fbm(x * s + 40, z * s + 40, 5, 5), cover = mix(0.72, 0.18, clouds);
          const d = smooth(cover, cover + 0.22, f) * smooth(0.0, 0.1, y) * mix(0.9, 1, clouds) + smooth(0.6, 1, clouds) * (1 - smooth(0.0, 0.1, y)) * 0.9;
          const lit = mix(1.5, 0.75, smooth(cover, cover + 0.45, f)) * (1 + 0.5 * Math.max(0, cosSun) ** 8 * (1 - clouds));
          for (let c = 0; c < 3; c++) rgb[c] = mix(rgb[c], mix(grey[c], greyL, 0.75) * lit * mix(1.7, 1, clouds) * (0.75 + 0.35 * y), clamp(d));
        }
        disc = smooth(Math.cos(SUN_RADIUS * 1.12), Math.cos(SUN_RADIUS * 0.88), cosSun);
      }
      const hill = ridge[i];
      if (el < hill) {
        const t = smooth(-0.35, 0, el), tex = 0.8 + 0.4 * value(phi * 160, el * 160, 4);
        // Wiese im Vordergrund, dunstige Bäume in der Ferne.
        const near: V3 = [0.06 * tex, 0.088 * tex, 0.028 * tex], far: V3 = [0.032 * tex, 0.046 * tex, 0.024 * tex], edge = smooth(hill - 0.004, hill, el), base = el < 0 ? near : far;
        for (let c = 0; c < 3; c++) {
          const s = (base[c] * ground[c]) / Math.PI * (el < 0 ? 1 : 0.8), haze = mix(0, 0.16, t * t);
          rgb[c] = mix(mix(s, ground[c] * 0.12, haze), rgb[c], el > 0 ? edge : 0);
        }
        disc *= edge;
      }
      for (let c = 0; c < 3; c++) {
        // Das Restleuchten der Nacht kommt vom Himmel; die Landschaft wirft davon nur wenig zurück.
        const v = rgb[c] + night[c] * (el < hill ? 0.05 : 1);
        b[k + c] = half(v);
        a[k + c] = disc > 0 ? half(v + discL[c] * disc) : b[k + c];
      }
      a[k + 3] = b[k + 3] = one;
    }
  }
  return { width, height, withSun: a, withoutSun: b, sun, ground };
}

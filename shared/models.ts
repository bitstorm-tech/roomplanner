import { CommandError } from './commands.ts';
import { cross, EPS, sub } from './geometry.ts';
import type { Footprint, Vec3 } from './model.ts';

/** Einstellbarer Wert eines Möbelmodells. */
export type ParamSpec =
  | { label: string; default: number; min: number; max: number; step?: number; unit?: string }
  | { label: string; default: string; options: Record<string, string> }
  | { label: string; default: string; color: true }
  | { label: string; default: boolean };
export type ParamSpecs = Record<string, ParamSpec>;
export type ParamValue = number | string | boolean;
export type ParamValues = Record<string, ParamValue>;
export type Resolved<P extends ParamSpecs> = { [K in keyof P]: P[K]['default'] extends number ? number : P[K]['default'] extends boolean ? boolean : string };

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Sagt, was an einem Wert nicht stimmt. null = in Ordnung. */
function complaint(spec: ParamSpec, v: unknown): string | null {
  if ('min' in spec) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 'braucht eine Zahl';
    if (v < spec.min - 1e-9 || v > spec.max + 1e-9) return `muss zwischen ${spec.min} und ${spec.max} liegen`;
    return spec.step === 1 && !Number.isInteger(v) ? 'braucht eine ganze Zahl' : null;
  }
  if ('options' in spec) return typeof v === 'string' && Object.hasOwn(spec.options, v) ? null : `erlaubt nur: ${Object.keys(spec.options).join(', ')}`;
  if ('color' in spec) return typeof v === 'string' && HEX.test(v) ? null : 'braucht einen Hexwert wie "#f1efea"';
  return typeof v === 'boolean' ? null : 'braucht true oder false';
}

/** Ergänzt Vorgaben. lenient übergeht Werte, die ein inzwischen geändertes Modell nicht mehr kennt. */
export function resolveParams<P extends ParamSpecs>(specs: P, given: ParamValues = {}, lenient = false): Resolved<P> {
  const out: ParamValues = Object.fromEntries(Object.entries(specs).map(([k, s]) => [k, s.default]));
  for (const [k, v] of Object.entries(given)) {
    const spec = Object.hasOwn(specs, k) ? specs[k] : undefined, bad = spec ? complaint(spec, v) : 'gibt es bei diesem Modell nicht';
    if (!bad) out[k] = v;
    else if (!lenient) throw new CommandError('invalid_params', `Wert "${k}" ${bad}.`, `Einstellbar: ${Object.entries(specs).map(([n, s]) => `${n} (${s.label}, Vorgabe ${s.default})`).join(', ') || 'nichts'}`);
  }
  return out as Resolved<P>;
}

/** Prüft die Angaben eines Modells, die TypeScript zur Laufzeit nicht garantiert. */
export function specProblems(specs: ParamSpecs): string[] {
  return Object.entries(specs).flatMap(([k, s]) => {
    if (!s || typeof s !== 'object' || !s.label) return [`params.${k} braucht label und default.`];
    const bad = complaint(s, s.default);
    return bad ? [`params.${k}: Die Vorgabe ${JSON.stringify(s.default)} passt nicht, der Wert ${bad}.`] : [];
  });
}

export const validSize = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every((x) => Number.isFinite(x) && x > 0);

/** Jede Kante eines streng konvexen Umrisses hat alle übrigen Ecken auf derselben Seite. */
export function footprintProblem(shape: Footprint | undefined, [width, depth]: Vec3): string | null {
  if (!Array.isArray(shape?.points) || shape.points.length < 3) return 'footprint.points braucht mindestens drei Ecken.';
  const { points, frontEdge } = shape;
  if (!Number.isInteger(frontEdge) || frontEdge < 0 || frontEdge >= points.length) return 'footprint.frontEdge muss eine Kante ab Index 0 bezeichnen.';
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return 'footprint.points braucht Zahlenpaare [x, z].';
    if (Math.abs(p[0]) > width / 2 + EPS || p[1] < -EPS || p[1] > depth + EPS) return 'footprint liegt außerhalb der Maße aus size.';
  }
  for (const [i, a] of points.entries()) {
    const next = (i + 1) % points.length, edge = sub(points[next], a);
    if (points.some((p, j) => j !== i && j !== next && cross(edge, sub(p, a)) <= 1e-10))
      return 'footprint muss streng konvex sein. Ecken von oben im Uhrzeigersinn angeben, ohne den Startpunkt zu wiederholen.';
  }
  return null;
}

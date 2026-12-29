import type * as THREE from 'three/webgpu';
import type { Footprint, Vec2, Vec3 } from '../../shared/model.ts';
import type { ParamSpecs, Resolved } from '../../shared/models.ts';

/**
 * Baukasten für Möbel in src/models. Koordinaten in Metern, von vorne gesehen:
 * x von links nach rechts mit 0 in der Mitte, y vom Boden (0) nach oben, z von der Rückseite (0) nach vorne.
 */
export interface Kit {
  THREE: typeof THREE;
  /** Furnier oder Massivholz. kind: Holzart oder eigener Farbton als Hexwert. */
  wood(kind: keyof typeof WOODS | (string & {}), roughness?: number): THREE.MeshPhysicalMaterial;
  /** Lack, Folie oder Melamin in beliebiger Farbe. */
  paint(hex: string, roughness?: number): THREE.MeshPhysicalMaterial;
  metal(kind: 'steel' | 'aluminium' | 'brass' | 'black'): THREE.MeshPhysicalMaterial;
  /** Scheiben als eine einzelne Fläche ohne Dicke bauen: mesh mit THREE.PlaneGeometry. Ein Quader bräche das Licht mehrfach. */
  glass(kind?: 'clear' | 'satin'): THREE.MeshPhysicalMaterial;
  /** Eigenes Material, wenn die übrigen nicht passen. */
  material(p: THREE.MeshPhysicalMaterialParameters): THREE.MeshPhysicalMaterial;
  /** Quader zwischen zwei Ecken mit gebrochenen Kanten. */
  box(m: THREE.Material, from: Vec3, to: Vec3, o?: Shaping): void;
  /** Umlaufender Rahmen mit Gehrung, von vorne gesehen, z. B. für Glas- und Kassettentüren. */
  frame(m: THREE.Material, from: Vec3, to: Vec3, width: number, o?: Shaping): void;
  cylinder(m: THREE.Material, from: Vec3, to: Vec3, radius: number, o?: { round?: boolean; grain?: Grain }): void;
  /** Umriss in der Ansicht von vorne, von z0 bis z1 in die Tiefe gezogen. Für andere Richtungen in group drehen. */
  extrude(m: THREE.Material, outline: Vec2[], z0: number, z1: number, o?: Shaping & { holes?: Vec2[][] }): void;
  /** Drehkörper um die senkrechte Achse durch at. profile: [Radius, Höhe] von unten nach oben. */
  lathe(m: THREE.Material, profile: Vec2[], at?: Vec3): void;
  /** Beliebige Geometrie von Three.js. */
  mesh(m: THREE.Material, geometry: THREE.BufferGeometry, o?: { grain?: Grain }): void;
  /** Verschiebt und dreht alles, was in build entsteht. turn: Grad um x, y und z. */
  group(o: { at?: Vec3; turn?: Vec3 }, build: () => void): void;
}
export type Grain = 'x' | 'y' | 'z';
export interface Shaping { /** Fase in Metern. */ bevel?: number; /** Faserrichtung, sonst entlang der längsten Seite. */ grain?: Grain }

export const WOODS = { oak: '#b98f62', 'oak-light': '#d8c6aa', walnut: '#7a5237', beech: '#cda073', pine: '#dcb987', birch: '#dfc9a5', 'oak-black': '#3a332d' } as const;

export interface Model<P extends ParamSpecs = ParamSpecs> {
  name: string;
  /** Woran man das Möbel erkennt: Art, Aufteilung, Material, Farbe. Danach wird gesucht. */
  description: string;
  /** Woher Maße und Aussehen stammen, z. B. "Aufmaß und Fotos". */
  source: string;
  params: P;
  /** Gesamtmaße [Breite, Tiefe, Höhe] einschließlich Griffen und Füßen. */
  size: (p: Resolved<P>) => Vec3;
  /** Optional für abweichende Grundrisse. points enthält [x, z] wie in build, von oben im Uhrzeigersinn.
   * frontEdge zählt ab 0 und bezeichnet die Kante von points[i] zur nächsten Ecke. */
  footprint?: (p: Resolved<P>) => Footprint;
  build: (kit: Kit, p: Resolved<P>) => void;
}
export const defineModel = <P extends ParamSpecs>(m: Model<P>): Model<P> => m;


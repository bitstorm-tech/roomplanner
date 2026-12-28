import type { Vec3 } from './model.ts';

/** Eintrag im Möbelkatalog. Jede Version ist unveränderlich; Überarbeitungen bekommen eine neue Nummer. */
export interface AssetMeta {
  id: string;
  version: number;
  name: string;
  description: string;
  /** Breite, Tiefe, Höhe in Metern. */
  size: Vec3;
  /** Woher Maße und Aussehen stammen, z. B. Aufmaß, Fotos oder Produktseite. */
  source: string;
  triangles: number;
  bytes: number;
  materials: string[];
  /** Endung der aufbewahrten Quelldatei (py oder blend), falls vorhanden. */
  sourceFile: 'py' | 'blend' | null;
  created: string;
}

/** Zugriff der Befehle auf den Katalog. Wirft einen CommandError mit Hinweis, wenn es das Modell nicht gibt. */
export interface AssetLookup {
  get(id: string, version?: number): AssetMeta;
}

export const assetUrl = (id: string, version: number) => `/api/assets/${id}/${version}.glb`;

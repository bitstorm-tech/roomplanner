import type { Footprint, Furniture, Vec3 } from './model.ts';
import type { ParamSpecs, ParamValue, ParamValues } from './models.ts';

/** Modell im Möbelkatalog, unabhängig davon, ob es als Code oder als GLB-Datei vorliegt. */
export interface AssetInfo {
  id: string;
  /** Zahl: GLB-Modell, jede Version ist unveränderlich. Text: Prüfsumme eines Modells in src/models; es gilt immer der aktuelle Stand. */
  version: number | string;
  name: string;
  description: string;
  /** Breite, Tiefe, Höhe in Metern, bei einstellbaren Modellen mit den Vorgaben. */
  size: Vec3;
  footprint?: Footprint;
  /** Woher Maße und Aussehen stammen, z. B. Aufmaß, Fotos oder Produktseite. */
  source: string;
  /** Einstellbare Werte, nur bei Modellen als Code. */
  params: ParamSpecs;
}

/** Beschreibung einer importierten GLB-Datei, wie sie im Katalog gespeichert ist. */
export interface AssetMeta extends Omit<AssetInfo, 'params'> {
  version: number;
  triangles: number;
  bytes: number;
  materials: string[];
  /** Endung der aufbewahrten Quelldatei (py oder blend), falls vorhanden. */
  sourceFile: 'py' | 'blend' | null;
  created: string;
}

export type FurnitureModel = Pick<Furniture, 'asset' | 'version' | 'name' | 'size' | 'params' | 'footprint'>;
export interface AssetChoice {
  version?: number;
  /** Neue Werte. null stellt die Vorgabe wieder her. */
  params?: Record<string, ParamValue | null>;
  /** Bisherige Werte; was das Modell nicht mehr kennt, fällt weg. */
  previous?: ParamValues;
}

/** Zugriff der Befehle auf den Katalog. */
export interface AssetLookup {
  /** Wirft einen CommandError mit Hinweis, wenn es das Modell oder einen Wert nicht gibt. */
  choose(id: string, choice: AssetChoice): FurnitureModel;
  /** Aktueller Stand eines aufgestellten Modells, das als Code vorliegt; sonst null. */
  current(f: Furniture): FurnitureModel | null;
}

export const assetUrl = (id: string, version: number | string) => `/api/assets/${id}/${version}.${typeof version === 'number' ? 'glb' : 'js'}`;

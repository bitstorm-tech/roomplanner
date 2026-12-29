import type { Finish, Tiles } from './model.ts';
import { MATERIAL_BY_ID } from './materials.ts';

/** Reihen, nach denen sich der Versatz wiederholt. */
export const BOND_ROWS = { grid: 1, half: 2, third: 3 } as const;

/** Verlegung einer Oberfläche: Vorgaben des Materials und eigene Angaben. null bei allem, was keine Fliese ist. */
export function tilesOf(f: Finish): Tiles | null {
  const preset = MATERIAL_BY_ID.get(f.material)?.tiles;
  return preset ? { ...preset, ...f.tiles } : null;
}

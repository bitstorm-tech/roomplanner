import type { ParamValues } from './models.ts';

/**
 * Datenmodell. Alle Längen in Metern, Winkel in Grad.
 * Grundriss: x zeigt nach Osten, y nach Norden, z nach oben (vor Drehung durch site.north).
 * Räume speichern ihre lichten Innenmaße; die Wanddicke wird nach außen angetragen.
 */
export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

/** Format und Verlegung von Fliesen. */
export interface Tiles {
  /** Maße der einzelnen Fliese ohne Fuge. */
  width: number;
  height: number;
  joint: number;
  jointColor: string;
  /** Kreuzfuge oder Versatz je Reihe um die Hälfte bzw. ein Drittel. */
  bond: 'grid' | 'half' | 'third';
  gloss: 'matt' | 'satin' | 'gloss';
}

export interface Finish {
  material: string;
  color?: string;
  /** Drehung des Musters in Grad (z. B. Verlegerichtung). */
  rotation?: number;
  /** Nur bei Fliesen. Was fehlt, gibt das Material vor. */
  tiles?: Partial<Tiles>;
}

/** Oberfläche einer Wand. Mit lower ist sie geteilt, z. B. unten Fliesen und oben Farbe. */
export interface WallFinish extends Finish {
  /** Unterer Teil vom Boden bis height, auf Wunsch mit einer Abschlussleiste darüber. */
  lower?: Finish & { height: number; trim?: { height: number; color: string } };
}

export interface Wall {
  id: string;
  thickness: number;
  /** Überschreibt die Wandoberfläche des Raums vollständig, z. B. für eine Akzentwand. */
  finish?: WallFinish;
}

export type OpeningType = 'door' | 'window' | 'passage';

export interface Opening {
  id: string;
  type: OpeningType;
  wall: string;
  /** Abstand der linken Kante vom linken Wandende, von innen gesehen. */
  offset: number;
  width: number;
  height: number;
  /** Unterkante über dem Boden. */
  sill: number;
  /** Türen: flush, panel, glass. Fenster: flush oder glass-block. */
  style: 'flush' | 'panel' | 'glass' | 'glass-block';
  /** Flügelzahl bei Tür (1 oder 2) und Fenster (1 bis 6). */
  leaves: number;
  hinge: 'left' | 'right';
  swing: 'in' | 'out';
  /** Öffnungswinkel in Grad, 0 = geschlossen. */
  open: number;
  color: string;
  frameColor: string;
}

export interface Slope {
  /** Wand, an der die Schräge beginnt. */
  wall: string;
  kneeHeight: number;
  /** Neigung in Grad gegen die Waagerechte. */
  angle: number;
}

export interface Lamp {
  on: boolean;
  lumens: number;
  kelvin: number;
}

/** Konvexer Umriss in lokalen Modellkoordinaten [x, z], von oben im Uhrzeigersinn. */
export interface Footprint {
  points: Vec2[];
  /** Index der ersten Ecke der Frontkante, gezählt ab 0. */
  frontEdge: number;
}

/** Aufgestelltes Möbel mit den zur Planung benötigten Maßen aus dem Katalog. */
export interface Furniture {
  id: string;
  /** Katalog-ID und Version: Nummer eines GLB-Modells oder Prüfsumme eines Modells als Code, siehe AssetInfo. */
  asset: string;
  version: number | string;
  /** Eingestellte Werte, soweit sie von den Vorgaben des Modells abweichen. */
  params?: ParamValues;
  name: string;
  /** Breite, Tiefe, Höhe. */
  size: Vec3;
  /** Ohne Angabe gilt das Rechteck aus Breite und Tiefe. */
  footprint?: Footprint;
  /** Mitte des umschließenden Rechtecks im Grundriss. */
  position: Vec2;
  /** Unterkante über dem Boden. */
  elevation: number;
  /** Grad gegen den Uhrzeigersinn. 0 = Vorderseite zeigt nach -y (Süden im Grundriss). */
  rotation: number;
}

/** Vom Menschen gesetzte Stelle, an der ein Agent etwas platzieren soll. */
export interface Marker {
  id: string;
  /** Was hierhin soll, in den Worten des Menschen. Darf leer sein. */
  note: string;
  /** Lage im Grundriss. */
  position: Vec2;
  /** Höhe über dem Boden. */
  height: number;
}

/** Lage und Optik der Kamera zu einem Foto, in Koordinaten des Grundrisses mit z über dem Boden. */
export interface PhotoCamera {
  position: Vec3;
  /** Richtungen, in die das Bild nach rechts und nach unten läuft. Ihr Kreuzprodukt ist die Blickrichtung. */
  right: Vec3;
  down: Vec3;
  /** Brennweite, Bildmitte und Größe in Bildpunkten. */
  focal: Vec2;
  center: Vec2;
  size: Vec2;
}

/** Foto aus einem Raumscan. Es zeigt, wie die Oberflächen wirklich aussehen. */
export interface Photo {
  /** Name der Datei in data/fotos. */
  file: string;
  /** Was zu sehen ist: "floor", "ceiling", Wand-IDs und IDs von Öffnungen. */
  surfaces: string[];
  /** Fehlt bei Fotos, die nicht während des Scans entstanden sind. */
  camera?: PhotoCamera;
}

export interface Room {
  id: string;
  name: string;
  /** Innenecken im Uhrzeigersinn. walls[i] verläuft von points[i] zu points[i + 1]. */
  points: Vec2[];
  walls: Wall[];
  height: number;
  slopes: Slope[];
  openings: Opening[];
  furniture: Furniture[];
  markers: Marker[];
  /** Fehlt ohne Fotos. */
  photos?: Photo[];
  floor: Finish;
  wallFinish: WallFinish;
  ceiling: Finish;
  skirting: { height: number; color: string } | null;
  lamp: Lamp;
}

export interface Daylight {
  month: number;
  day: number;
  /** Ortszeit als Sonnenzeit, 0 bis 24. */
  hour: number;
  /** Bewölkung, 0 = klar, 1 = bedeckt. */
  clouds: number;
}

export interface Project {
  id: string;
  name: string;
  revision: number;
  rooms: Room[];
  site: {
    latitude: number;
    /** Kompassrichtung, in die die +y-Achse des Grundrisses zeigt. 0 = Norden, 90 = Osten. */
    north: number;
  };
  daylight: Daylight;
  /** Belichtungskorrektur in Blendenstufen, zusätzlich zur Automatik. */
  exposure: number;
}

/** Ergänzt Felder, die ältere gespeicherte Projekte noch nicht kennen. */
export function upgradeProject(p: Project): Project {
  return p.rooms.every((r) => r.furniture && r.markers) ? p : { ...p, rooms: p.rooms.map((r) => ({ ...r, furniture: r.furniture ?? [], markers: r.markers ?? [] })) };
}

export function emptyProject(id: string, name: string): Project {
  return {
    id,
    name,
    revision: 0,
    rooms: [],
    site: { latitude: 50, north: 0 },
    daylight: { month: 5, day: 15, hour: 10, clouds: 0.15 },
    exposure: 0,
  };
}

/** Materialkatalog. Jede Oberfläche der App (Boden, Wand, Decke) verweist über `id` hierauf. */
export type SurfaceKind = 'floor' | 'wall' | 'ceiling';

export interface MaterialDef {
  id: string;
  name: string;
  description: string;
  kinds: SurfaceKind[];
  /** Name des Textursatzes in public/textures, ohne Endung. null = glatte Farbe. */
  texture: string | null;
  /** Kantenlänge, die eine Texturkachel in der Realität abdeckt (Meter). */
  tileSize: number;
  /** Standardfarbe. Multipliziert die (neutral gehaltene) Textur. */
  color: string;
  roughness: number;
  normalScale: number;
  /** false = Farben sind fest in der Textur enthalten. */
  tintable?: boolean;
  /** Klarlack bzw. Versiegelung, 0 bis 1. */
  clearcoat?: number;
}

export const MATERIALS: MaterialDef[] = [
  { id: 'paint', name: 'Wandfarbe, glatt', description: 'Mit der Rolle gestrichene, glatte Wand. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'roller', tileSize: 0.6, color: '#f1efea', roughness: 0.92, normalScale: 0.25 },
  { id: 'woodchip', name: 'Raufaser, gestrichen', description: 'Klassische Raufasertapete mit Anstrich. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'woodchip', tileSize: 0.8, color: '#f1efea', roughness: 0.92, normalScale: 0.7 },
  { id: 'plaster', name: 'Rauputz', description: 'Gleichmäßig gekörnter Putz. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'plaster', tileSize: 0.8, color: '#ebe7df', roughness: 0.95, normalScale: 1 },
  { id: 'concrete', name: 'Sichtbeton', description: 'Glatter Beton mit Wolken und feinen Poren.', kinds: ['wall', 'ceiling', 'floor'], texture: 'concrete', tileSize: 2.4, color: '#b9b6b0', roughness: 0.75, normalScale: 0.5 },
  { id: 'brick', name: 'Klinker', description: 'Rotes Sichtmauerwerk im Läuferverband mit heller Fuge. Farbe ist fest.', kinds: ['wall'], texture: 'brick', tileSize: 1.0, color: '#ffffff', roughness: 0.9, normalScale: 1, tintable: false },
  { id: 'brick-painted', name: 'Mauerwerk, gestrichen', description: 'Überstrichenes Mauerwerk. Farbe frei wählbar.', kinds: ['wall'], texture: 'brick-painted', tileSize: 1.0, color: '#efece6', roughness: 0.85, normalScale: 1 },
  { id: 'tile-metro', name: 'Metrofliesen 20 × 10 cm', description: 'Glänzende Wandfliesen im Halbverband.', kinds: ['wall'], texture: 'tile-metro', tileSize: 1.2, color: '#f4f4f1', roughness: 0.12, normalScale: 0.8 },
  { id: 'oak-planks', name: 'Eiche Landhausdiele', description: 'Geölte Eichendielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#c2a37d', roughness: 0.55, normalScale: 0.6 },
  { id: 'oak-light-planks', name: 'Eiche hell, Landhausdiele', description: 'Weiß geölte, helle Eichendielen.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#d8c6aa', roughness: 0.6, normalScale: 0.6 },
  { id: 'walnut-planks', name: 'Nussbaumdiele', description: 'Dunkle Nussbaumdielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#7a5237', roughness: 0.5, normalScale: 0.6 },
  { id: 'oak-herringbone', name: 'Eiche Fischgrät', description: 'Fischgrätparkett aus Eiche, Stäbe 60 × 10 cm, matt versiegelt.', kinds: ['floor'], texture: 'herringbone', tileSize: 2.4, color: '#b8956c', roughness: 0.45, normalScale: 0.5, clearcoat: 0.15 },
  { id: 'tile-stone', name: 'Feinsteinzeug 60 × 60 cm', description: 'Matte Bodenfliesen mit schmaler Fuge.', kinds: ['floor', 'wall'], texture: 'tile-60', tileSize: 1.2, color: '#b8b3aa', roughness: 0.45, normalScale: 0.6 },
  { id: 'carpet', name: 'Teppichboden', description: 'Kurzflor-Teppich. Farbe frei wählbar.', kinds: ['floor'], texture: 'carpet', tileSize: 0.6, color: '#9a958c', roughness: 1, normalScale: 1 },
];

/** Holz ohne Dielenfugen für Möbel; Farbe und Glanz bestimmt das Modell. */
export const VENEER: MaterialDef = { id: 'veneer', name: 'Holz', description: 'Durchgehende Maserung für Möbel.', kinds: [], texture: 'veneer', tileSize: 2.4, color: '#b98f62', roughness: 0.5, normalScale: 0.5 };

/** Mittlere lineare Helligkeit aller einfärbbaren Texturen; der Renderer gleicht sie aus. */
export const TEXTURE_MEAN = 0.7;
/** Mittelwert der Rauheitskarten. */
export const ROUGHNESS_MEAN = 0.8;

export const MATERIAL_BY_ID = new Map(MATERIALS.map((m) => [m.id, m]));

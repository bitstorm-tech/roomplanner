import type { Tiles } from './model.ts';

/** Materialkatalog. Jede Oberfläche der App (Boden, Wand, Decke) verweist über `id` hierauf. */
export type SurfaceKind = 'floor' | 'wall' | 'ceiling';

export type TileLook = 'plain' | 'mosaic' | 'stone' | 'marble' | 'cotto' | 'broken';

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
  /** Fliesen: Vorgaben für Format und Verlegung. Ihre Textur entsteht im Browser, texture und tileSize gelten nicht. */
  tiles?: Tiles;
  /** Aussehen der einzelnen Fliese. */
  look?: TileLook;
  /** Wie weit der Belag vor der Wand steht, wenn er nur ihren unteren Teil bedeckt (Meter). Kleiner als TOUCH, damit Markierungen darauf zur Wand zählen. */
  depth?: number;
}

const tile = (id: string, name: string, description: string, look: TileLook, color: string, tiles: Tiles): MaterialDef =>
  ({ id, name, description, kinds: ['wall', 'floor'], texture: null, tileSize: 1, color, roughness: 1, normalScale: 1, tiles, look, depth: 0.009 });

export const MATERIALS: MaterialDef[] = [
  { id: 'paint', name: 'Wandfarbe, glatt', description: 'Mit der Rolle gestrichene, glatte Wand. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'roller', tileSize: 0.6, color: '#f1efea', roughness: 0.92, normalScale: 0.25 },
  { id: 'woodchip', name: 'Raufaser, gestrichen', description: 'Klassische Raufasertapete mit Anstrich. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'woodchip', tileSize: 0.8, color: '#f1efea', roughness: 0.92, normalScale: 0.7 },
  { id: 'plaster', name: 'Rauputz', description: 'Gleichmäßig gekörnter Putz. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'plaster', tileSize: 0.8, color: '#ebe7df', roughness: 0.95, normalScale: 1 },
  { id: 'plaster-fine', name: 'Kalkputz, fein', description: 'Fein geriebener Putz mit leichten Wolken. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'plaster-fine', tileSize: 1.6, color: '#ece8df', roughness: 0.95, normalScale: 1 },
  { id: 'concrete', name: 'Sichtbeton', description: 'Glatter Beton mit Wolken und feinen Poren.', kinds: ['wall', 'ceiling', 'floor'], texture: 'concrete', tileSize: 2.4, color: '#b9b6b0', roughness: 0.75, normalScale: 0.5 },
  { id: 'brick', name: 'Klinker', description: 'Rotes Sichtmauerwerk im Läuferverband mit heller Fuge. Farbe ist fest.', kinds: ['wall'], texture: 'brick', tileSize: 1.0, color: '#ffffff', roughness: 0.9, normalScale: 1, tintable: false },
  { id: 'brick-painted', name: 'Mauerwerk, gestrichen', description: 'Überstrichenes Mauerwerk. Farbe frei wählbar.', kinds: ['wall'], texture: 'brick-painted', tileSize: 1.0, color: '#efece6', roughness: 0.85, normalScale: 1 },
  { id: 'boards', name: 'Profilholz, natur', description: 'Nut-und-Feder-Bretter aus Fichte, 10 cm breit, senkrecht. Mit rotation 90 waagerecht.', kinds: ['wall', 'ceiling'], texture: 'boards', tileSize: 2.4, color: '#d9b27c', roughness: 0.5, normalScale: 1, depth: 0.009 },
  { id: 'boards-painted', name: 'Profilholz, gestrichen', description: 'Deckend gestrichene Nut-und-Feder-Bretter, 10 cm breit, senkrecht. Farbe frei wählbar.', kinds: ['wall', 'ceiling'], texture: 'boards-painted', tileSize: 1.2, color: '#efece4', roughness: 0.45, normalScale: 1, depth: 0.009 },
  tile('tile-plain', 'Fliesen, einfarbig', 'Glatte Keramikfliesen in jeder Größe und Farbe.', 'plain', '#f1f0ec', { width: 0.2, height: 0.2, joint: 0.002, jointColor: '#c9c7c1', bond: 'grid', gloss: 'gloss' }),
  tile('tile-metro', 'Metrofliesen', 'Glänzende Fliesen im Halbverband, üblich 20 × 10 cm.', 'plain', '#f4f4f1', { width: 0.2, height: 0.1, joint: 0.002, jointColor: '#c4c2bc', bond: 'half', gloss: 'gloss' }),
  tile('tile-mosaic', 'Mosaik', 'Kleine quadratische Fliesen mit lebhaft wechselndem Farbton.', 'mosaic', '#7fa3a3', { width: 0.025, height: 0.025, joint: 0.002, jointColor: '#d5d3cd', bond: 'grid', gloss: 'gloss' }),
  tile('tile-broken', 'Bruchmosaik, Naturstein', 'Unregelmäßig gebrochene Steinstücke in Rot-, Ocker- und Brauntönen mit breiter heller Fuge. width und height sind die mittlere Größe eines Stücks.', 'broken', '#a9714f', { width: 0.04, height: 0.04, joint: 0.005, jointColor: '#ddd0bb', bond: 'grid', gloss: 'matt' }),
  tile('tile-stone', 'Feinsteinzeug', 'Steinfarbene Fliesen mit feinen Wolken, üblich 60 × 60 cm.', 'stone', '#b8b3aa', { width: 0.6, height: 0.6, joint: 0.003, jointColor: '#8f8b84', bond: 'grid', gloss: 'matt' }),
  tile('tile-marble', 'Fliesen in Marmoroptik', 'Helle Fliesen mit grauen Adern, je Fliese verschieden.', 'marble', '#eceae6', { width: 0.6, height: 0.6, joint: 0.002, jointColor: '#cfccc6', bond: 'grid', gloss: 'gloss' }),
  tile('tile-cotto', 'Terrakotta', 'Unglasierte Tonfliesen mit breiter Fuge und wechselndem Brand.', 'cotto', '#b5714d', { width: 0.3, height: 0.3, joint: 0.008, jointColor: '#a89c8c', bond: 'grid', gloss: 'matt' }),
  { id: 'oak-planks', name: 'Eiche Landhausdiele', description: 'Geölte Eichendielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#c2a37d', roughness: 0.55, normalScale: 0.6 },
  { id: 'oak-light-planks', name: 'Eiche hell, Landhausdiele', description: 'Weiß geölte, helle Eichendielen.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#d8c6aa', roughness: 0.6, normalScale: 0.6 },
  { id: 'walnut-planks', name: 'Nussbaumdiele', description: 'Dunkle Nussbaumdielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#7a5237', roughness: 0.5, normalScale: 0.6 },
  { id: 'oak-herringbone', name: 'Eiche Fischgrät', description: 'Fischgrätparkett aus Eiche, Stäbe 60 × 10 cm, matt versiegelt.', kinds: ['floor'], texture: 'herringbone', tileSize: 2.4, color: '#b8956c', roughness: 0.45, normalScale: 0.5, clearcoat: 0.15 },
  { id: 'oak-grey-planks', name: 'Eiche grau, Landhausdiele', description: 'Grau geölte Eichendielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#a39a8d', roughness: 0.6, normalScale: 0.6 },
  { id: 'pine-planks', name: 'Kieferndiele', description: 'Honigfarbene Kieferndielen, 20 cm breit.', kinds: ['floor'], texture: 'planks', tileSize: 4.8, color: '#d2a368', roughness: 0.5, normalScale: 0.6 },
  { id: 'oak-strip', name: 'Eiche Schiffsboden', description: 'Fertigparkett aus drei schmalen Stabreihen je Diele, matt versiegelt.', kinds: ['floor'], texture: 'strip', tileSize: 2.4, color: '#c09a6b', roughness: 0.42, normalScale: 0.5, clearcoat: 0.15 },
  { id: 'terrazzo', name: 'Terrazzo', description: 'Geschliffener Boden mit Steinsplittern. Farbe bestimmt den Grundton.', kinds: ['floor', 'wall'], texture: 'terrazzo', tileSize: 1.2, color: '#d6d1c8', roughness: 0.3, normalScale: 0.2 },
  { id: 'linoleum', name: 'Linoleum', description: 'Matter Belag mit feiner Marmorierung. Farbe frei wählbar.', kinds: ['floor'], texture: 'linoleum', tileSize: 1.6, color: '#8c9184', roughness: 0.55, normalScale: 0.3 },
  { id: 'carpet', name: 'Teppichboden', description: 'Kurzflor-Teppich. Farbe frei wählbar.', kinds: ['floor'], texture: 'carpet', tileSize: 0.6, color: '#9a958c', roughness: 1, normalScale: 1 },
];

/** Holz ohne Dielenfugen für Möbel; Farbe und Glanz bestimmt das Modell. */
export const VENEER: MaterialDef = { id: 'veneer', name: 'Holz', description: 'Durchgehende Maserung für Möbel.', kinds: [], texture: 'veneer', tileSize: 2.4, color: '#b98f62', roughness: 0.5, normalScale: 0.5 };

/** Mittlere lineare Helligkeit aller einfärbbaren Texturen; der Renderer gleicht sie aus. */
export const TEXTURE_MEAN = 0.7;
/** Mittelwert der Rauheitskarten. */
export const ROUGHNESS_MEAN = 0.8;

export const MATERIAL_BY_ID = new Map(MATERIALS.map((m) => [m.id, m]));

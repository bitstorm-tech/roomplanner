import { z } from 'zod';
import type { AssetLookup } from './assets.ts';
import type { Finish, Furniture, Marker, Opening, Project, Room, Vec2, Wall, WallFinish } from './model.ts';
import { changeModel, furnitureWarnings, keepFurniture, placeAtWall, PROJECTION, SKIRTING_DEPTH, turn, wallBehind } from './furniture.ts';
import { furnitureSpot, inRoom, keepMarkers, markerNumber, markerWarnings, nearestWall, TOUCH } from './markers.ts';
import { MATERIAL_BY_ID, type SurfaceKind } from './materials.ts';
import { tilesOf } from './tiles.ts';
import { fitScan, HOME_LIMIT, layoutHome, validCamera, matchOpenings, moveCamera, PHOTO_FILE, PHOTO_LIMIT, placeCamera, placeHoles, placeOpenings, type HomeScan, type Scan } from './scan.ts';
import {
  add, bounds, ceilingHeightAt, distanceToSegment, dot, EPS, heightOnTop, len, mul, neighborsOf, polygonsOverlap, round, selfIntersects, signedArea, sub, wallFrame, wallHoles, wallTop,
} from './geometry.ts';

export class CommandError extends Error {
  code: string;
  hint?: string;
  constructor(code: string, message: string, hint?: string) {
    super(message);
    this.code = code;
    this.hint = hint;
  }
}

// ---------- Bausteine der Eingabeschemata ----------
const meters = (min: number, max: number, text: string) => z.number().min(min).max(max).describe(`${text} In Metern.`);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als Hexwert wie "#f1efea" angeben').describe('Farbe als Hexwert, z. B. "#f1efea".');
const id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/, 'Nur Kleinbuchstaben, Ziffern, - und _').describe('Eigene ID vergeben, um in derselben batch-Liste darauf verweisen zu können.');
const vec2 = z.tuple([z.number().min(-500).max(500), z.number().min(-500).max(500)]);
const roomRef = z.string().describe('Raum-ID, z. B. "wohnzimmer".');
const wallRef = z.string().describe('Wand-ID, z. B. "wohnzimmer.w1".');
const openingRef = z.string().describe('ID der Öffnung, z. B. "wohnzimmer.window1".');
const finish = z.strictObject({
  material: z.string().describe('Material-ID aus list_materials.'),
  color: color.optional(),
  rotation: z.number().min(-360).max(360).optional().describe('Drehung des Musters in Grad, z. B. Verlegerichtung der Dielen oder 45 für diagonal verlegte Fliesen.'),
  tiles: z
    .strictObject({
      width: meters(0.01, 3, 'Breite einer Fliese ohne Fuge.'),
      height: meters(0.01, 3, 'Höhe einer Fliese ohne Fuge, auf dem Boden ihre Länge in y-Richtung.'),
      joint: meters(0, 0.03, 'Fugenbreite, z. B. 0.002.'),
      jointColor: color.describe('Fugenfarbe als Hexwert.'),
      bond: z.enum(['grid', 'half', 'third']).describe('grid = Kreuzfuge, half = Halbverband, third = Drittelverband. Ohne Wirkung bei Bruchmosaik.'),
      gloss: z.enum(['matt', 'satin', 'gloss']).describe('matt, seidenmatt oder glänzend.'),
    })
    .partial()
    .optional()
    .describe('Nur bei Fliesen (list_materials nennt dort tiles): Format und Verlegung. Was fehlt, gibt das Material vor.'),
});
const wallFinish = finish.extend({
  lower: finish
    .extend({
      height: meters(0.05, 20, 'Höhe über dem Boden, bis zu der dieser Teil reicht.'),
      trim: z.strictObject({ height: meters(0.005, 0.2, 'Höhe der Leiste.'), color }).optional().describe('Abschlussleiste, die auf dem unteren Teil sitzt, z. B. {"height":0.025,"color":"#f1ead9"}.'),
    })
    .optional()
    .describe('Teilt die Wand: eigene Oberfläche vom Boden bis height, z. B. Fliesen bis 1.2. Darüber gilt die übrige Angabe. Ohne lower ist die Wand ungeteilt.'),
});
const thickness = meters(0.03, 1, 'Wanddicke.');
const slope = z.strictObject({
  wall: z.string().describe('Wand, an der die Dachschräge beginnt. Als Wand-ID oder kurz "w1".'),
  kneeHeight: meters(0, 6, 'Höhe, in der die Schräge an dieser Wand beginnt (Kniestock).'),
  angle: z.number().min(5).max(85).describe('Neigung gegen die Waagerechte in Grad.'),
});
const skirting = z.strictObject({ height: meters(0.02, 0.3, 'Höhe der Sockelleiste.'), color }).nullable().describe('Sockelleiste oder null für keine.');

const walk = z
  .array(
    z.strictObject({
      length: meters(0.05, 100, 'Gemessene Länge der Wand innen.'),
      turn: z.number().min(-175).max(175).default(90).describe('Drehung an der Ecke am Ende dieser Wand: 90 = nach rechts (normale Zimmerecke), -90 = nach links (vorspringende Ecke).'),
    }),
  )
  .min(2)
  .max(100);

const openingShared = {
  offset: meters(0, 100, 'Abstand der linken Kante vom linken Wandende, von innen gesehen.').optional(),
  offsetRight: meters(0, 100, 'Alternativ: Abstand der rechten Kante vom rechten Wandende, von innen gesehen.').optional(),
  align: z.enum(['left', 'center', 'right']).optional().describe('Alternativ zu offset: Öffnung an der Wand ausrichten.'),
  width: meters(0.2, 20, 'Breite der Maueröffnung einschließlich Rahmen.').optional(),
  height: meters(0.2, 10, 'Höhe der Maueröffnung einschließlich Rahmen.').optional(),
  sill: meters(0, 8, 'Brüstungshöhe: Unterkante der Öffnung über dem Boden. 0 bei Türen und bodentiefen Fenstern.').optional(),
  style: z.enum(['flush', 'panel', 'glass', 'glass-block']).optional().describe('Türblatt: glatt, Kassette oder Glasausschnitt. Fenster: flush für Flügel oder glass-block für Glasbausteine im automatischen 25-cm-Raster.'),
  leaves: z.int().min(1).max(6).optional().describe('Zahl der Flügel. Tür: 1 oder 2, Fenster: 1 bis 6.'),
  hinge: z.enum(['left', 'right']).optional().describe('Seite der Bänder, von innen gesehen.'),
  swing: z.enum(['in', 'out']).optional().describe('Tür öffnet in den Raum (in) oder aus ihm heraus (out).'),
  open: z.number().min(0).max(120).optional().describe('Öffnungswinkel der Tür in Grad, 0 = geschlossen.'),
  color: color.optional().describe('Farbe des Türblatts.'),
  frameColor: color.optional().describe('Farbe von Zarge, Fensterrahmen oder Glasbausteinfugen.'),
};

const vec3 = z.tuple([z.number(), z.number(), z.number()]), pixels = z.tuple([z.number(), z.number()]);
/** Inhalt einer Datei der iPhone-App "Raumscan", wie ihn read_scan liefert. */
const scanFile = z.strictObject({
  format: z.literal('raumplaner-scan'),
  version: z.literal(1),
  name: z.string().min(1).max(80).describe('Anzeigename des Raums.'),
  height: meters(1, 20, 'Lichte Raumhöhe.'),
  corners: z.array(vec2).min(3).max(100).describe('Innenecken im Uhrzeigersinn. Wand 1 verläuft von der ersten zur zweiten Ecke.'),
  walls: z.array(z.strictObject({ scanned: z.number().positive(), measured: z.number().positive().optional() })).describe('Je Wand die Länge aus dem Scan und, falls nachgemessen, die mit dem Laser.'),
  openings: z
    .array(
      z.strictObject({
        type: z.enum(['door', 'window', 'passage']),
        wall: z.int().min(1).describe('Nummer der Wand, gezählt ab 1.'),
        offset: meters(0, 100, 'Abstand der linken Kante vom linken Wandende, von innen gesehen.'),
        width: meters(0.2, 20, 'Breite.'),
        height: meters(0.2, 10, 'Höhe.'),
        sill: meters(0, 8, 'Unterkante über dem Boden.'),
      }),
    )
    .max(100),
  projections: z
    .array(
      z.strictObject({
        wall: z.int().min(1).describe('Nummer der Wand, gezählt ab 1.'),
        offset: meters(0, 100, 'Abstand der linken Kante vom linken Wandende, von innen gesehen.'),
        width: meters(0.1, 10, 'Breite.'),
        depth: meters(0.03, 1, 'Tiefe ab der Wand.'),
        height: meters(0.1, 5, 'Höhe über dem Boden.'),
      }),
    )
    .max(50)
    .optional()
    .describe('Vorsprünge, die nicht bis zur Decke reichen. Sie werden als Möbel "vorwand" aufgestellt.'),
  photos: z
    .array(
      z.strictObject({
        file: z.string().regex(PHOTO_FILE, 'Dateiname aus read_scan'),
        surfaces: z.array(z.string().regex(/^(floor|ceiling|(wall|opening)[1-9]\d{0,2})$/)).min(1).max(300),
        camera: z.strictObject({ position: vec3, right: vec3, down: vec3, focal: pixels, center: pixels, size: pixels }).refine(validCamera, 'Bildgröße oder Brennweite sind unmöglich.').optional(),
      }),
    )
    .max(PHOTO_LIMIT)
    .optional()
    .describe('Fotos der Oberflächen mit Lage der Kamera. Unverändert aus read_scan übernehmen.'),
});

/** Inhalt einer Datei der iPhone-App mit mehreren Räumen. */
const homeFile = z.strictObject({
  format: z.literal('raumplaner-wohnung'),
  version: z.literal(1),
  name: z.string().min(1).max(80),
  rooms: z.array(z.strictObject({
    at: z.tuple([z.number().min(-1000).max(1000), z.number().min(-1000).max(1000)]).describe('Verschiebung der Ecken im gemeinsamen Grundriss, nach dem Drehen.'),
    angle: z.number().min(-7).max(7).describe('Drehung der Ecken in Bogenmaß.'),
    floor: z.number().min(-1000).max(1000).describe('Höhe des Fußbodens.'),
    scan: scanFile,
  })).min(1).max(HOME_LIMIT),
});

const furnitureRef = z.string().describe('ID des aufgestellten Möbels, z. B. "schlafzimmer.schrank-eiche".');
const markerRef = z.string().describe('ID der Markierung, z. B. "wohnzimmer.marker1".');
const assetRef = z.string().describe('Katalog-ID aus list_assets, z. B. "schrank-eiche".');
const modelParams = z.record(z.string(), z.union([z.number(), z.string(), z.boolean(), z.null()])).optional();
const furnitureShared = {
  marker: markerRef.optional().describe('Statt wall oder at: an diese Markierung des Menschen setzen. An der Wand sitzt das Möbel mittig auf der Markierung, an der Decke hängt es darunter, sonst steht es darauf; dicht vor einer Wand rückt es mit der Rückseite heran. elevation, distance und rotation übersteuern das. Die Markierung ist danach erledigt und verschwindet.'),
  keepMarker: z.boolean().optional().describe('Mit marker: true lässt die Markierung stehen, wenn dort noch mehr hinkommt.'),
  offset: z.number().min(-10).max(100).optional().describe('Mit wall: Abstand der linken Möbelkante vom linken Wandende, von innen gesehen. In Metern.'),
  offsetRight: z.number().min(-10).max(100).optional().describe('Alternativ: Abstand der rechten Möbelkante vom rechten Wandende. In Metern.'),
  align: z.enum(['left', 'center', 'right']).optional().describe('Alternativ zu offset: an der Wand ausrichten.'),
  distance: meters(0, 20, 'Mit wall: Abstand der Rückseite von der Wand. Ohne Angabe direkt an der Wand bzw. vor der Sockelleiste.').optional(),
  at: vec2.optional().describe('Statt wall frei im Raum: Mitte der Stellfläche [x, y].'),
  rotation: z.number().min(-360).max(360).optional().describe('Nur frei im Raum: Grad gegen den Uhrzeigersinn. 0 = Vorderseite zeigt nach -y, 90 = nach +x.'),
  elevation: meters(0, 20, 'Unterkante über dem Boden, z. B. für Hängeschränke oder Dinge auf einem Tisch.').optional(),
};

// ---------- Hilfen ----------
function slug(name: string): string {
  const s = name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return s || 'raum';
}

function unique(base: string, taken: (s: string) => boolean, sep = '-'): string {
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}${sep}${i}`)) return `${base}${sep}${i}`;
}

const nextId = (room: Room, prefix: string, from = 1) => {
  const used = new Set([...room.walls.map((w) => w.id), ...room.openings.map((o) => o.id), ...room.furniture.map((f) => f.id), ...room.markers.map((m) => m.id)]);
  for (let i = from; ; i++) if (!used.has(`${room.id}.${prefix}${i}`)) return `${room.id}.${prefix}${i}`;
};

/** Zählt über die offenen Markierungen hinaus weiter, damit eine neue nicht die Nummer einer eben erledigten vor ihnen bekommt. */
const nextMarkerId = (room: Room) => nextId(room, 'marker', Math.max(0, ...room.markers.map((m) => Number(markerNumber(m.id)))) + 1);

const listOr = (xs: string[], none: string) => (xs.length ? xs.join(', ') : none);

export function getRoom(p: Project, ref: string): Room {
  const r = p.rooms.find((x) => x.id === ref) ?? p.rooms.find((x) => x.name.toLowerCase() === ref.toLowerCase());
  if (!r) throw new CommandError('room_not_found', `Raum "${ref}" gibt es nicht.`, `Vorhandene Räume: ${listOr(p.rooms.map((x) => x.id), 'noch keine – zuerst create_room aufrufen')}`);
  return r;
}

export function getWall(p: Project, ref: string): { room: Room; wall: Wall; index: number } {
  for (const room of p.rooms) {
    const index = room.walls.findIndex((w) => w.id === ref);
    if (index >= 0) return { room, wall: room.walls[index], index };
  }
  throw new CommandError('wall_not_found', `Wand "${ref}" gibt es nicht.`, `Vorhandene Wände: ${listOr(p.rooms.flatMap((r) => r.walls.map((w) => w.id)), 'keine')}`);
}

export function getOpening(p: Project, ref: string): { room: Room; opening: Opening } {
  for (const room of p.rooms) {
    const opening = room.openings.find((o) => o.id === ref);
    if (opening) return { room, opening };
  }
  throw new CommandError('opening_not_found', `Öffnung "${ref}" gibt es nicht.`, `Vorhandene Öffnungen: ${listOr(p.rooms.flatMap((r) => r.openings.map((o) => o.id)), 'keine')}`);
}

export function getFurniture(p: Project, ref: string): { room: Room; furniture: Furniture } {
  for (const room of p.rooms) {
    const furniture = room.furniture.find((f) => f.id === ref);
    if (furniture) return { room, furniture };
  }
  throw new CommandError('furniture_not_found', `Möbel "${ref}" ist nicht aufgestellt.`, `Aufgestellt: ${listOr(p.rooms.flatMap((r) => r.furniture.map((f) => f.id)), 'noch nichts – Modelle zeigt list_assets, aufstellen mit place_asset')}`);
}

export function getMarker(p: Project, ref: string): { room: Room; marker: Marker } {
  for (const room of p.rooms) {
    const marker = room.markers.find((m) => m.id === ref);
    if (marker) return { room, marker };
  }
  throw new CommandError('marker_not_found', `Markierung "${ref}" gibt es nicht.`, `Offene Markierungen: ${listOr(p.rooms.flatMap((r) => r.markers.map((m) => m.id)), 'keine – der Mensch setzt sie in der App')}`);
}

function checkFinish(f: Finish, kind: SurfaceKind): Finish {
  const def = MATERIAL_BY_ID.get(f.material);
  const valid = [...MATERIAL_BY_ID.values()].filter((m) => m.kinds.includes(kind)).map((m) => m.id).join(', ');
  if (!def) throw new CommandError('material_not_found', `Material "${f.material}" gibt es nicht.`, `Für diese Fläche möglich: ${valid}`);
  if (!def.kinds.includes(kind)) throw new CommandError('material_wrong_surface', `Material "${f.material}" passt nicht auf diese Fläche (${kind}).`, `Möglich: ${valid}`);
  const tiles = tilesOf(f);
  if (f.tiles && !tiles) throw new CommandError('tiles_not_supported', `"${f.material}" besteht nicht aus Fliesen.`, `tiles gilt für: ${[...MATERIAL_BY_ID.values()].filter((m) => m.tiles && m.kinds.includes(kind)).map((m) => m.id).join(', ')}`);
  return f;
}

function checkWallFinish(f: WallFinish): WallFinish {
  checkFinish(f, 'wall');
  if (f.lower) checkFinish(f.lower, 'wall');
  return f;
}

/** Wandkürzel "w1" innerhalb eines Raums auflösen. */
const localWall = (room: Room, ref: string) => {
  const full = ref.includes('.') ? ref : `${room.id}.${ref}`;
  if (!room.walls.some((w) => w.id === full)) throw new CommandError('wall_not_found', `Wand "${ref}" gehört nicht zum Raum "${room.id}".`, `Wände: ${room.walls.map((w) => w.id).join(', ')}`);
  return full;
};

/** Bringt Punkte in den Uhrzeigersinn und entfernt doppelte Ecken. */
function normalize(points: Vec2[]): Vec2[] {
  let p = points.map(([x, y]): Vec2 => [round(x, 4), round(y, 4)]);
  p = p.filter((q, i) => len(sub(q, p[(i + 1) % p.length])) > 1e-3);
  return signedArea(p) > 0 ? p.reverse() : p;
}

function fromWalk(steps: { length: number; turn: number }[], heading: number): { points: Vec2[]; notes: string[] } {
  const points: Vec2[] = [[0, 0]];
  let h = heading;
  for (const s of steps) {
    const r = (h * Math.PI) / 180;
    points.push(add(points[points.length - 1], [Math.sin(r) * s.length, Math.cos(r) * s.length]));
    h += s.turn;
  }
  const last = points[points.length - 1], gap = len(last), notes: string[] = [];
  if (gap <= 0.12) {
    // Aufmaß schließt fast: Messfehler gleichmäßig über alle Ecken verteilen.
    points.pop();
    const n = steps.length;
    for (let i = 1; i < points.length; i++) points[i] = sub(points[i], mul(last, i / n));
    if (gap > 0.002) notes.push(`Das Aufmaß schließt mit ${round(gap * 100, 1)} cm Abweichung. Der Messfehler wurde auf alle Wände verteilt.`);
  } else notes.push(`Die letzte Wand wurde automatisch ergänzt, sie ist ${round(gap)} m lang. Bitte mit dem Maß vor Ort vergleichen.`);
  return { points, notes };
}

function placeOpening(room: Room, o: Opening, a: { offset?: number; offsetRight?: number; align?: 'left' | 'center' | 'right' }) {
  const given = [a.offset, a.offsetRight, a.align].filter((x) => x !== undefined).length;
  if (given > 1) throw new CommandError('ambiguous_position', 'Nur eines von offset, offsetRight oder align angeben.');
  const L = wallFrame(room, room.walls.findIndex((w) => w.id === o.wall)).length;
  if (a.offset !== undefined) o.offset = a.offset;
  else if (a.offsetRight !== undefined) o.offset = L - a.offsetRight - o.width;
  else if (a.align === 'left') o.offset = 0.1;
  else if (a.align === 'right') o.offset = L - o.width - 0.1;
  else if (a.align === 'center') o.offset = (L - o.width) / 2;
  o.offset = round(o.offset, 4);
}

type FurniturePosition = { offset?: number; offsetRight?: number; align?: 'left' | 'center' | 'right'; distance?: number; at?: Vec2; rotation?: number; elevation?: number };
/** Setzt ein Möbel an eine Wand oder frei in den Raum. Nur angegebene Werte ändern sich. */
function placeFurniture(room: Room, f: Furniture, a: FurniturePosition, wall?: string) {
  if (a.elevation !== undefined) f.elevation = a.elevation;
  const given = [a.offset, a.offsetRight, a.align].filter((x) => x !== undefined).length, along = given > 0 || a.distance !== undefined;
  if (given > 1) throw new CommandError('ambiguous_position', 'Nur eines von offset, offsetRight oder align angeben.');
  if ((wall || along) && (a.at || a.rotation !== undefined)) throw new CommandError('ambiguous_position', 'Entweder an eine Wand stellen (wall mit offset, offsetRight, align, distance) oder frei in den Raum (at, rotation).', 'An der Wand ergibt sich die Drehung von selbst: Die Rückseite zeigt zur Wand.');
  if (wall || along) {
    const now = wallBehind(room, f), index = wall ? room.walls.findIndex((w) => w.id === localWall(room, wall)) : now?.index;
    if (index === undefined) throw new CommandError('wall_required', `"${f.id}" steht an keiner Wand.`, 'wall mit angeben oder mit at frei verschieben.');
    const same = now && now.index === index ? now : null, L = wallFrame(room, index).length, w = f.size[0];
    const offset = a.offset ?? (a.offsetRight !== undefined ? L - a.offsetRight - w : a.align === 'left' ? 0 : a.align === 'right' ? L - w : a.align === 'center' || !same ? (L - w) / 2 : same.offset);
    const rest = room.skirting && f.elevation < room.skirting.height ? SKIRTING_DEPTH : 0;
    Object.assign(f, placeAtWall(room, index, f.size, offset, a.distance ?? (same ? same.distance : rest)));
  }
  if (a.at) f.position = a.at.map((v) => round(v, 4)) as Vec2;
  if (a.rotation !== undefined) f.rotation = turn(a.rotation);
}

/** Wie placeFurniture, zusätzlich mit einer Markierung als Ziel. */
function placeAnywhere(ctx: Ctx, room: Room, f: Furniture, { marker: ref, keepMarker, ...pos }: FurniturePosition & { marker?: string; keepMarker?: boolean }, wall?: string) {
  if (!ref) return placeFurniture(room, f, pos, wall);
  const { room: home, marker } = getMarker(ctx.project, ref);
  if (home !== room) throw new CommandError('marker_wrong_room', `Markierung "${ref}" liegt in "${home.id}", nicht in "${room.id}".`, 'Das Möbel dort mit place_asset neu aufstellen und hier mit delete_furniture entfernen.');
  if (wall || pos.at || pos.offset !== undefined || pos.offsetRight !== undefined || pos.align) throw new CommandError('ambiguous_position', 'Entweder marker angeben oder die Lage selbst bestimmen (wall, offset, offsetRight, align, at).');
  const spot = furnitureSpot(room, marker, f.size), elevation = pos.elevation ?? spot.elevation;
  if ('wall' in spot && pos.rotation === undefined) placeFurniture(room, f, { ...pos, offset: spot.offset, elevation }, spot.wall);
  else placeFurniture(room, f, { ...pos, at: marker.position, elevation });
  if (keepMarker) return;
  room.markers = room.markers.filter((m) => m !== marker);
  ctx.notes.push(`Markierung "${ref}" ist erledigt und wurde entfernt.`);
}

/** Prüft die Lage einer Markierung und übernimmt sie. Nur angegebene Werte ändern sich. */
function placeMarker(room: Room, m: Marker, a: { wall?: string; offset?: number; at?: Vec2; height?: number }) {
  if (a.wall && a.at) throw new CommandError('ambiguous_position', 'Entweder wall mit offset angeben oder at.');
  if (!a.wall !== (a.offset === undefined)) throw new CommandError('position_required', 'wall und offset gehören zusammen.');
  if (a.wall) {
    const full = localWall(room, a.wall), f = wallFrame(room, room.walls.findIndex((w) => w.id === full));
    if (a.offset! > f.length + EPS) throw new CommandError('marker_outside_room', `offset ${a.offset} m liegt hinter dem Ende der Wand "${full}".`, `offset muss zwischen 0 und ${round(f.length)} liegen.`);
    m.position = add(f.start, mul(f.dir, a.offset!)).map((v) => round(v, 4)) as Vec2;
  }
  if (a.at) {
    if (!inRoom(room, a.at)) throw new CommandError('marker_outside_room', `[${a.at.join(', ')}] liegt nicht im Raum "${room.id}".`);
    // Messungenauigkeit: Was die Wand fast berührt, liegt auf ihr.
    const near = nearestWall(room, a.at), f = near && near.distance <= TOUCH ? wallFrame(room, near.index) : null;
    m.position = (f ? add(f.start, mul(f.dir, near!.offset)) : a.at).map((v) => round(v, 4)) as Vec2;
  }
  if (a.height !== undefined) m.height = a.height;
  const free = ceilingHeightAt(room, m.position);
  if (m.height > free + TOUCH) throw new CommandError('marker_outside_room', `Die Markierung läge auf ${round(m.height)} m, dort ist der Raum nur ${round(free)} m hoch.`);
  m.height = round(Math.min(m.height, Math.max(0, free)), 4);
}

// ---------- Prüfung des Gesamtzustands ----------
export function validate(p: Project): string[] {
  const warnings: string[] = [];
  for (const room of p.rooms) {
    if (room.points.length < 3) throw new CommandError('invalid_polygon', `Raum "${room.id}" braucht mindestens drei Ecken.`);
    if (selfIntersects(room.points)) throw new CommandError('invalid_polygon', `Die Wände von "${room.id}" überschneiden sich.`, 'Reihenfolge der Ecken oder Vorzeichen von turn prüfen.');
    if (Math.abs(signedArea(room.points)) < 0.2) throw new CommandError('invalid_polygon', `Raum "${room.id}" ist kleiner als 0,2 m².`);
    room.walls.forEach((wall, i) => {
      const L = wallFrame(room, i).length, top = wallTop(room, i);
      if (L < 0.03) throw new CommandError('wall_too_short', `Wand "${wall.id}" wäre nur ${round(L * 100, 1)} cm lang.`);
      if (Math.min(...top.map((t) => t[1])) < 0) throw new CommandError('slope_too_low', `Die Dachschräge reicht an Wand "${wall.id}" unter den Boden.`, 'Winkel verkleinern oder kneeHeight vergrößern.');
      const own = room.openings.filter((o) => o.wall === wall.id);
      for (const o of own) {
        if (o.style === 'glass-block' && o.type !== 'window') throw new CommandError('invalid_style', 'Glasbausteine sind nur bei Fenstern möglich.');
        if (o.offset < -EPS || o.offset + o.width > L + EPS)
          throw new CommandError('opening_outside_wall', `"${o.id}" (Breite ${o.width} m, offset ${round(o.offset)} m) passt nicht in Wand "${wall.id}" mit ${round(L)} m Länge.`, o.width > L + EPS ? `width darf höchstens ${round(L)} sein.` : `offset muss zwischen 0 und ${round(L - o.width)} liegen.`);
        const free = Math.min(heightOnTop(top, o.offset), heightOnTop(top, o.offset + o.width));
        if (o.sill + o.height > free + EPS) throw new CommandError('opening_too_high', `"${o.id}" endet bei ${round(o.sill + o.height)} m, dort ist die Wand aber nur ${round(free)} m hoch.`, 'height oder sill verkleinern.');
      }
      const holes = wallHoles(p, room, i);
      for (let a = 0; a < holes.length; a++)
        for (let b = a + 1; b < holes.length; b++) {
          const x = holes[a], y = holes[b];
          if (x.from < y.to - EPS && y.from < x.to - EPS && x.bottom < y.top - EPS && y.bottom < x.top - EPS)
            throw new CommandError('openings_overlap', `"${x.opening.id}" und "${y.opening.id}" überschneiden sich in Wand "${wall.id}".`, 'In einer gemeinsamen Wand genügt eine Tür in einem der beiden Räume; sie wird auf der anderen Seite automatisch ausgespart.');
        }
      for (const h of holes) {
        if (!h.own || !h.interior) continue;
        const n = neighborsOf(p, room, i).find((x) => h.from < x.to && h.to > x.from);
        if (n && (h.from < n.from - 0.01 || h.to > n.to + 0.01)) warnings.push(`"${h.opening.id}" ragt über die gemeinsame Wand mit "${n.room.id}" hinaus.`);
        if (h.opening.type === 'window') warnings.push(`"${h.opening.id}" ist ein Fenster in einer Innenwand zu "${n?.room.id}".`);
      }
    });
    // Eine Tür im Nachbarraum erschließt diesen Raum mit.
    if (!room.walls.some((_, i) => wallHoles(p, room, i).some((h) => h.opening.type !== 'window'))) warnings.push(`Raum "${room.id}" hat noch keine Tür und keinen Durchgang.`);
    warnings.push(...furnitureWarnings(p, room), ...markerWarnings(room));
  }
  for (let i = 0; i < p.rooms.length; i++)
    for (let j = i + 1; j < p.rooms.length; j++)
      if (polygonsOverlap(p.rooms[i].points, p.rooms[j].points))
        throw new CommandError('rooms_overlap', `Die Räume "${p.rooms[i].id}" und "${p.rooms[j].id}" überschneiden sich.`, 'Raum mit update_room (moveTo) verschieben oder beim Anlegen attachTo verwenden.');
  return [...new Set(warnings)];
}

// ---------- Befehle ----------
interface Ctx {
  project: Project;
  notes: string[];
  changed: Set<string>;
  assets: AssetLookup;
}

export interface Command<S extends z.ZodType = z.ZodType> {
  name: string;
  title: string;
  description: string;
  input: S;
  run: (ctx: Ctx, args: any) => void;
}

/** Führt einen anderen Befehl als Teil des laufenden aus. */
function step(ctx: Ctx, name: string, args: object) {
  const c = COMMAND_BY_NAME.get(name)!;
  c.run(ctx, parseArgs(c.input, args, name));
}

const PHOTO_NOTE = 'wie die Oberflächen aussehen. Bis sie übernommen sind, steht alles neutral da: Ablauf in get_guide unter "Oberflächen aus Fotos übernehmen".';

/** Prüft, was das Schema nicht ausdrücken kann. */
function checkScan(s: Scan) {
  const n = s.corners.length, again = 'Datei in der iPhone-App neu teilen.';
  if (s.walls.length !== n || [...s.openings, ...(s.projections ?? [])].some((o) => o.wall > n)) throw new CommandError('invalid_scan', 'Die Scan-Datei passt nicht zusammen: Ecken, Wände, Öffnungen und Vorsprünge widersprechen sich.', again);
  const known = new Set(['floor', 'ceiling', ...s.corners.map((_, i) => `wall${i + 1}`), ...s.openings.map((_, i) => `opening${i + 1}`)]);
  if (s.photos?.some((p) => p.surfaces.some((x) => !known.has(x)))) throw new CommandError('invalid_scan', 'Ein Foto zeigt eine Wand oder Öffnung, die es im Scan nicht gibt.', again);
  if (signedArea(s.corners) > 0) throw new CommandError('invalid_scan', 'Die Ecken der Scan-Datei laufen gegen den Uhrzeigersinn.', again);
  if (normalize(s.corners).length !== n) throw new CommandError('invalid_scan', 'In der Scan-Datei liegen zwei Ecken aufeinander.', 'Raum in der iPhone-App prüfen oder neu scannen.');
}

/** Stellt die gescannten Vorsprünge auf. Eine Vorwand, die dort schon steht, bekommt die neuen Maße. */
function placeProjections(ctx: Ctx, room: Room, s: Scan, walls: string[]) {
  const before = room.furniture.filter((f) => f.asset === PROJECTION).map((f) => ({ f, at: wallBehind(room, f) }));
  for (const { wall: number, offset, ...params } of s.projections ?? []) {
    const wall = walls[number - 1], index = room.walls.findIndex((w) => w.id === wall), L = wallFrame(room, index).length, width = Math.min(params.width, L);
    const place = { wall, offset: round(Math.max(0, Math.min(offset, L - width)), 4), distance: 0, params: { ...params, width } };
    const known = before.findIndex(({ f, at }) => at?.index === index && at.offset < place.offset + width && place.offset < at.offset + f.size[0]);
    if (known >= 0) {
      const [{ f }] = before.splice(known, 1);
      step(ctx, 'update_furniture', { furniture: f.id, ...place });
      ctx.notes.push(`"${f.id}" hat jetzt die Maße aus dem Scan.`);
    } else {
      step(ctx, 'place_asset', { asset: PROJECTION, ...place });
      ctx.notes.push(`"${room.furniture.at(-1)!.id}" ist ein Vorsprung aus dem Scan.`);
    }
  }
}

/** Legt einen gescannten Raum ohne Öffnungen an. points: Ecken an ihrem Platz, sonst steht er rechts neben den vorhandenen. */
function addScannedRoom(ctx: Ctx, s: Scan, points?: Vec2[]): Room {
  const { rooms } = ctx.project, at = points ? undefined : rooms.length ? [round(bounds(rooms.flatMap((r) => r.points)).maxX + 1), 0] : [0, 0];
  // Heller Estrich statt der sonst üblichen Eiche, damit niemand das Vorgegebene für erkannt hält.
  step(ctx, 'create_room', { name: s.name, points: points ?? s.corners, height: s.height, ...(at ? { at } : {}), floor: { material: 'concrete' } });
  return rooms.at(-1)!;
}

/**
 * Baut die Öffnungen aller Räume einer Wohnung ein. Eine Tür zwischen zwei Räumen steht in beiden Scans, gehört aber nur einmal ins Projekt.
 * Liefert je Raum die IDs in der Reihenfolge des Scans.
 */
function placeHomeOpenings(ctx: Ctx, rooms: Room[], scans: Scan[]): (string | undefined)[][] {
  const ids: (string | undefined)[][] = scans.map((s) => s.openings.map(() => undefined));
  // Türen zuerst: Steht sie beim Scannen offen, sieht der andere Raum dort nur einen Durchgang.
  const rank = { door: 0, window: 1, passage: 2 };
  const all = scans.flatMap((s, r) => s.openings.map((o, k) => ({ r, k, o }))).sort((a, b) => rank[a.o.type] - rank[b.o.type]);
  for (const { r, k, o } of all) {
    const room = rooms[r], index = o.wall - 1, end = o.offset + o.width;
    const share = (h: { from: number; to: number }) => Math.min(end, h.to) - Math.max(o.offset, h.from);
    const hit = wallHoles(ctx.project, room, index).filter((h) => share(h) > EPS && o.sill < h.top - EPS && h.bottom < o.sill + o.height - EPS).sort((a, b) => share(b) - share(a))[0];
    if (hit) {
      ids[r][k] = hit.opening.id;
      if (share(hit) < 0.5 * Math.min(o.width, hit.to - hit.from)) ctx.notes.push(`Eine Öffnung in "${room.walls[index].id}" überschneidet sich mit "${hit.opening.id}" und entfällt. Bitte prüfen.`);
      continue;
    }
    const { wall: _wall, ...size } = o;
    step(ctx, 'add_opening', { ...size, wall: room.walls[index].id });
    ids[r][k] = room.openings.at(-1)!.id;
  }
  // Die Reihenfolge wie im Scan, nicht nach Art.
  rooms.forEach((room, r) => room.openings.sort((a, b) => ids[r].indexOf(a.id) - ids[r].indexOf(b.id)));
  return ids;
}

/** Ordnet die Fotos den Flächen des Raums zu. walls, openings und points in der Reihenfolge des Scans. */
function placePhotos(ctx: Ctx, room: Room, s: Scan, points: Vec2[], walls: string[], openings: (string | undefined)[]) {
  if (!s.photos?.length) return;
  const place = placeCamera(s.corners, points);
  const name = (x: string) => (x.startsWith('wall') ? walls[Number(x.slice(4)) - 1] : x.startsWith('opening') ? openings[Number(x.slice(7)) - 1] : x);
  room.photos = s.photos.map(({ file, surfaces, camera }) => ({ file, surfaces: surfaces.map(name).filter((x) => x !== undefined), ...(camera ? { camera: place(camera) } : {}) }));
  ctx.notes.push(`${room.photos.length === 1 ? 'Ein Foto zeigt' : `${room.photos.length} Fotos zeigen`}, ${PHOTO_NOTE}`);
}

function scanNotes(s: Scan, walls: string[]): string[] {
  const open = walls.filter((_, i) => s.walls[i].measured === undefined), off = Math.max(0, ...s.walls.map((w) => (w.measured === undefined ? 0 : Math.abs(w.measured - w.scanned))));
  return [
    ...(open.length ? [`Nicht mit dem Laser nachgemessen: ${open.join(', ')}. Ihre Länge folgt aus dem Scan und den übrigen Maßen.`] : []),
    ...(open.length < walls.length ? [`Größte Abweichung des Scans vom Laser: ${round(off * 100, 1)} cm.`] : []),
  ];
}

const define = <S extends z.ZodType>(c: { name: string; title: string; description: string; input: S; run: (ctx: Ctx, args: z.infer<S>) => void }): Command => c as unknown as Command;

const shiftVertex = (room: Room, i: number, d: Vec2) => {
  const n = room.points.length, k = ((i % n) + n) % n;
  room.points[k] = add(room.points[k], d).map((v) => round(v, 4)) as Vec2;
};

/** Verschiebt sich nur das linke Ende einer Wand, bleiben ihre Öffnungen an ihrem Platz im Raum. */
function keepOpenings(room: Room, change: () => void) {
  const before = new Map(room.walls.map((w, i) => [w.id, wallFrame(room, i)]));
  change();
  room.walls.forEach((w, i) => {
    const a = before.get(w.id), b = wallFrame(room, i);
    if (!a || len(sub(a.start, b.start)) < EPS || len(sub(a.end, b.end)) > EPS) return;
    for (const o of room.openings) if (o.wall === w.id) o.offset = round(dot(sub(add(a.start, mul(a.dir, o.offset)), b.start), b.dir), 4);
  });
}

const keepContents = (room: Room, change: () => void) => keepMarkers(room, () => keepFurniture(room, change));

/** Öffnungen, Schrägen und Oberflächen beim Teilen einer Wand auf die Teilstücke verteilen. */
function insertVertices(room: Room, index: number, at: { s: number; out: number }[]) {
  const f = wallFrame(room, index), wall = room.walls[index];
  const pts = at.map(({ s, out }) => add(add(f.start, mul(f.dir, s)), mul(f.inward, -out)).map((v) => round(v, 4)) as Vec2);
  const fresh: Wall[] = [];
  for (let i = 0; i < pts.length; i++) {
    const w: Wall = { id: nextId({ ...room, walls: [...room.walls, ...fresh] }, 'w'), thickness: wall.thickness };
    if (wall.finish) w.finish = structuredClone(wall.finish);
    fresh.push(w);
  }
  room.points.splice(index + 1, 0, ...pts);
  room.walls.splice(index + 1, 0, ...fresh);
  return fresh;
}

const DEFAULTS: Record<Opening['type'], Omit<Opening, 'id' | 'wall' | 'offset' | 'type'>> = {
  door: { width: 0.885, height: 2.01, sill: 0, style: 'flush', leaves: 1, hinge: 'left', swing: 'in', open: 0, color: '#f3f2ee', frameColor: '#f3f2ee' },
  window: { width: 1.2, height: 1.35, sill: 0.9, style: 'flush', leaves: 2, hinge: 'left', swing: 'in', open: 0, color: '#f5f5f3', frameColor: '#f5f5f3' },
  passage: { width: 1, height: 2.1, sill: 0, style: 'flush', leaves: 1, hinge: 'left', swing: 'in', open: 0, color: '#f3f2ee', frameColor: '#f3f2ee' },
};

export const COMMANDS: Command[] = [
  define({
    name: 'create_room',
    title: 'Raum anlegen',
    description:
      'Legt einen Raum mit Wänden, Boden und Decke an. Maße sind lichte Innenmaße. Form auf genau eine Art angeben: size (Rechteck), walls (Wand für Wand abgeschritten, im Uhrzeigersinn, ideal für ein Aufmaß vor Ort) oder points (Innenecken als Koordinaten). ' +
      'Weitere rechteckige Räume am besten mit attachTo an eine vorhandene Wand setzen; Abstand und Zwischenwand stimmen dann automatisch. Wände heißen danach <raum>.w1, .w2, … im Uhrzeigersinn; bei size ist w1 die Westwand, w2 Nord, w3 Ost, w4 Süd.',
    input: z.strictObject({
      name: z.string().min(1).max(80).describe('Anzeigename, z. B. "Wohnzimmer".'),
      id: id.optional(),
      size: z.strictObject({ width: meters(0.3, 100, 'Ausdehnung in x-Richtung (West–Ost), bei attachTo entlang der Wand.'), depth: meters(0.3, 100, 'Ausdehnung in y-Richtung (Süd–Nord), bei attachTo von der Wand weg.') }).optional(),
      walls: walk.optional().describe('Wände der Reihe nach im Uhrzeigersinn. Die letzte Wand darf fehlen, sie wird ergänzt.'),
      heading: z.number().min(-360).max(360).default(0).describe('Nur für walls: Richtung der ersten Wand in Grad, 0 = +y, 90 = +x.'),
      points: z.array(vec2).min(3).max(100).optional().describe('Innenecken [x, y] in Metern, Reihenfolge egal ob im oder gegen den Uhrzeigersinn.'),
      at: vec2.optional().describe('Position der südwestlichen Ecke des umschließenden Rechtecks. Ohne Angabe: Ursprung bzw. rechts neben den vorhandenen Räumen.'),
      attachTo: z
        .strictObject({
          wall: wallRef,
          offset: z.number().min(-100).max(100).default(0).describe('Beginn des neuen Raums, gemessen vom linken Ende dieser Wand, von innen gesehen.'),
          align: z.enum(['left', 'center', 'right']).optional().describe('Alternativ zu offset.'),
        })
        .optional()
        .describe('Rechteckigen Raum (size) außen an eine vorhandene Wand setzen.'),
      height: meters(1, 20, 'Lichte Raumhöhe.').default(2.5),
      wallThickness: thickness.default(0.115).describe('Wanddicke in Metern. Üblich: 0.115 Innenwand, 0.24 bis 0.365 Außenwand. Einzelne Wände mit update_wall ändern.'),
      slopes: z.array(slope).max(8).default([]).describe('Dachschrägen, z. B. [{"wall":"w1","kneeHeight":1.0,"angle":45}].'),
      floor: finish.optional(),
      wallFinish: wallFinish.optional(),
      ceiling: finish.optional(),
      skirting: skirting.optional(),
    }),
    run(ctx, a) {
      const { project: p } = ctx;
      if ([a.size, a.walls, a.points].filter(Boolean).length !== 1) throw new CommandError('shape_required', 'Genau eine Form angeben: size, walls oder points.');
      if (a.id && p.rooms.some((r) => r.id === a.id)) throw new CommandError('id_taken', `Die ID "${a.id}" ist schon vergeben.`);
      let points: Vec2[];
      if (a.attachTo) {
        if (!a.size) throw new CommandError('attach_needs_size', 'attachTo funktioniert nur zusammen mit size.', 'Andere Formen mit points in Weltkoordinaten anlegen oder mit at positionieren.');
        if (a.at) throw new CommandError('ambiguous_position', 'Entweder at oder attachTo angeben.');
        const { room, wall, index } = getWall(p, a.attachTo.wall), f = wallFrame(room, index), { width, depth } = a.size;
        const off = a.attachTo.align === 'center' ? (f.length - width) / 2 : a.attachTo.align === 'right' ? f.length - width : a.attachTo.offset;
        const at = (s: number, out: number) => add(add(f.start, mul(f.dir, s)), mul(f.inward, -out));
        points = normalize([at(off, wall.thickness), at(off + width, wall.thickness), at(off + width, wall.thickness + depth), at(off, wall.thickness + depth)]);
        // Zählung wie bei freistehenden Räumen beginnen: südwestliche Ecke zuerst.
        const first = points.reduce((b, q, i) => (q[0] + q[1] < points[b][0] + points[b][1] - EPS ? i : b), 0);
        points = [...points.slice(first), ...points.slice(0, first)];
      } else {
        if (a.size) points = [[0, 0], [0, a.size.depth], [a.size.width, a.size.depth], [a.size.width, 0]];
        else if (a.walls) {
          const w = fromWalk(a.walls, a.heading);
          points = w.points;
          ctx.notes.push(...w.notes);
          if (signedArea(points) > 0) throw new CommandError('wrong_direction', 'Die Wände laufen gegen den Uhrzeigersinn.', 'Im Raum stehend im Uhrzeigersinn messen; normale Zimmerecken haben turn 90.');
        } else points = a.points!;
        points = normalize(points);
        const b = bounds(points);
        let target = a.at;
        if (!target && !a.points) target = p.rooms.length ? [round(bounds(p.rooms.flatMap((r) => r.points)).maxX + 1), 0] : [0, 0];
        if (target) points = points.map((q) => add(q, sub(target, [b.minX, b.minY])).map((v) => round(v, 4)) as Vec2);
      }
      const roomId = a.id ?? unique(slug(a.name), (s) => p.rooms.some((r) => r.id === s));
      const room: Room = {
        id: roomId,
        name: a.name,
        points,
        walls: points.map((_, i) => ({ id: `${roomId}.w${i + 1}`, thickness: a.wallThickness })),
        height: a.height,
        slopes: [],
        openings: [],
        furniture: [],
        markers: [],
        floor: checkFinish(a.floor ?? { material: 'oak-planks' }, 'floor'),
        wallFinish: checkWallFinish(a.wallFinish ?? { material: 'paint' }),
        ceiling: checkFinish(a.ceiling ?? { material: 'paint', color: '#f7f6f3' }, 'ceiling'),
        skirting: a.skirting === undefined ? { height: 0.06, color: '#f3f2ee' } : a.skirting,
        lamp: { on: false, lumens: 1500, kelvin: 2900 },
      };
      room.slopes = a.slopes.map((s) => ({ ...s, wall: localWall(room, s.wall) }));
      p.rooms.push(room);
      ctx.changed.add(roomId);
    },
  }),

  define({
    name: 'import_scan',
    title: 'Raumscan übernehmen',
    description:
      'Legt einen Raum mit Türen, Fenstern und Durchgängen aus einer Datei der iPhone-App "Raumscan" an. Argumente sind der unveränderte Inhalt aus read_scan. Der Raum steht danach rechts neben den vorhandenen; mit update_room (moveTo, rotate) an seinen Platz schieben. notes nennt, welche Wände nur gescannt und nicht mit dem Laser nachgemessen sind. Der Scan kennt keine Oberflächen: Boden, Wände, Decke, Türen und Fenster stehen danach neutral da. Wie sie wirklich aussehen, zeigen die Fotos (get_photo).',
    input: scanFile,
    run(ctx, a) {
      checkScan(a);
      const room = addScannedRoom(ctx, a);
      const walls = room.walls.map((w) => w.id), openings = a.openings.map(({ wall, ...o }) => { step(ctx, 'add_opening', { ...o, wall: walls[wall - 1] }); return room.openings.at(-1)!.id; });
      placeProjections(ctx, room, a, walls);
      placePhotos(ctx, room, a, room.points, walls, openings);
      ctx.notes.push(...scanNotes(a, walls));
    },
  }),

  define({
    name: 'import_home',
    title: 'Wohnungsscan übernehmen',
    description:
      'Legt alle Räume einer Wohnung an, die mit der iPhone-App "Raumscan" in einem Durchgang gescannt ist. Sie stehen gleich richtig zueinander: gerade gerichtet, mit Zwischenwänden in der gescannten Dicke. Türen, die zwei Räume zeigen, entstehen nur einmal. Vorhandene Räume bleiben unverändert, die Wohnung steht rechts daneben. ' +
      'Danach mit get_floorplan prüfen und notes beachten. Einen einzelnen Raum der Datei übernimmt replace_with_scan.',
    input: z.strictObject({ scan: homeFile.describe('Inhalt der Datei.') }),
    run(ctx, { scan: home }) {
      const scans: Scan[] = home.rooms.map((r) => r.scan);
      scans.forEach(checkScan);
      const { points, notes } = layoutHome(home as HomeScan), before = ctx.project.rooms, right = before.length ? round(bounds(before.flatMap((r) => r.points)).maxX + 1) : 0;
      const rooms = scans.map((s, i) => addScannedRoom(ctx, s, points[i].map(([x, y]) => [x + right, y] as Vec2)));
      const ids = placeHomeOpenings(ctx, rooms, scans);
      rooms.forEach((room, i) => {
        const walls = room.walls.map((w) => w.id);
        placeProjections(ctx, room, scans[i], walls);
        placePhotos(ctx, room, scans[i], room.points, walls, ids[i]);
      });
      // Bei vielen Räumen zählt das Ganze, nicht jede einzelne Wand.
      const photos = scans.reduce((n, s) => n + (s.photos?.length ?? 0), 0), open = scans.reduce((n, s) => n + s.walls.filter((w) => w.measured === undefined).length, 0), total = scans.reduce((n, s) => n + s.walls.length, 0);
      const kept = ctx.notes.filter((n) => !n.includes(PHOTO_NOTE));
      ctx.notes.splice(0, ctx.notes.length, ...notes, ...kept,
        ...(rooms.length > 1 ? ['Die Zwischenwände haben die Dicke aus dem Scan, geschätzt auf etwa 3 cm genau.'] : []),
        ...(open ? [`Nicht mit dem Laser nachgemessen: ${open} von ${total} Wänden.`] : []),
        ...(photos ? [`${photos === 1 ? 'Ein Foto zeigt' : `${photos} Fotos zeigen`}, ${PHOTO_NOTE}`] : []));
    },
  }),

  define({
    name: 'replace_with_scan',
    title: 'Raum durch Scan ersetzen',
    description:
      'Übernimmt Form, Höhe, Türen und Fenster eines vorhandenen Raums aus einer Datei der iPhone-App "Raumscan". Der Scan wird selbst gedreht und eingepasst: Gemeinsame Wände mit Nachbarräumen bleiben liegen, Abweichungen gehen zu den übrigen Seiten. Name, IDs, Oberflächen, Möbel und Markierungen bleiben erhalten, Fotos eines früheren Scans ersetzt der neue durch seine. ' +
      'Halbhohe Vorsprünge stehen danach als Möbel "vorwand" an ihrer Wand. Türen eines Nachbarraums werden nicht doppelt eingebaut; Öffnungen, die der Scan nicht erkannt hat, bleiben stehen. Danach mit get_floorplan prüfen, ob die Lage stimmt, sonst undo und mit turn wiederholen.',
    input: z.strictObject({
      room: roomRef,
      scan: scanFile.describe('Unveränderter Inhalt aus read_scan.'),
      turn: z.int().min(0).max(3).default(0).describe('Zusätzliche Vierteldrehungen gegen den Uhrzeigersinn, falls die gefundene Lage falsch ist.'),
      openings: z.enum(['scan', 'keep']).default('scan').describe('Maße und Lage schon vorhandener Türen und Fenster: scan = aus dem Scan, keep = wie im Projekt.'),
    }),
    run(ctx, a) {
      const room = getRoom(ctx.project, a.room), { scan } = a;
      checkScan(scan);
      const fit = fitScan(ctx.project, room, scan, a.turn), old = room.walls.map((wall, i) => ({ wall, frame: wallFrame(room, i), shared: neighborsOf(ctx.project, room, i) }));
      const holes = placeHoles(ctx.project, room), fresh = placeOpenings(scan, fit.points), found = matchOpenings(fresh, holes);
      if (!fit.from.some((j) => j !== null)) throw new CommandError('scan_mismatch', `Der Scan passt in dieser Lage nicht zu "${room.id}".`, 'Eine andere Drehung (turn) versuchen oder den Scan mit import_scan als eigenen Raum anlegen.');

      const walls: Wall[] = [];
      for (const [i, j] of fit.from.entries()) {
        if (j !== null) { walls.push(old[j].wall); continue; }
        // Neue Wandstücke übernehmen Dicke und Oberfläche der nächstgelegenen alten Wand.
        const mid = mul(add(fit.points[i], fit.points[(i + 1) % fit.points.length]), 0.5);
        const near = old.reduce((b, w) => (distanceToSegment(mid, w.frame.start, w.frame.end) < distanceToSegment(mid, b.frame.start, b.frame.end) ? w : b)).wall;
        walls.push({ ...structuredClone(near), id: nextId({ ...room, walls: [...room.walls, ...walls] }, 'w') });
      }
      const openings = room.openings;
      keepContents(room, () => { Object.assign(room, { points: fit.points, walls, openings: [], height: scan.height }); });
      const slopes = room.slopes.filter((s) => walls.some((w) => w.id === s.wall));
      if (slopes.length < room.slopes.length) ctx.notes.push('Eine Dachschräge entfällt, weil es ihre Wand im Scan nicht gibt.');
      room.slopes = slopes;
      fit.from.forEach((j, i) => {
        if (j === null || !old[j].shared.length) return;
        const f = wallFrame(room, i), moved = Math.abs(dot(sub(mul(add(f.start, f.end), 0.5), old[j].frame.start), old[j].frame.inward));
        if (moved > 0.005) ctx.notes.push(`Die gemeinsame Wand mit "${old[j].shared[0].room.id}" wird ${round(moved * 100, 1)} cm dicker oder dünner.`);
      });

      /** Setzt eine Öffnung an ihre Stelle. false, wenn dort kein Platz ist. */
      const put = (o: Opening, index: number, center: Vec2) => {
        const f = wallFrame(room, index), size = { wall: walls[index].id, height: o.sill + o.height > room.height ? Math.floor((room.height - o.sill) * 1e4) / 1e4 : o.height };
        if (o.width > f.length + 0.001 || size.height < 0.2) return false;
        const width = Math.min(o.width, f.length), offset = Math.max(0, Math.min(f.length - width, round(dot(sub(center, f.start), f.dir) - width / 2, 4)));
        const next: Opening = { ...o, ...size, width, offset };
        if (room.openings.some((x) => x.wall === next.wall && x.offset < next.offset + width - EPS && next.offset < x.offset + x.width - EPS && x.sill < next.sill + next.height - EPS && next.sill < x.sill + x.height - EPS)) return false;
        room.openings.push(next);
        return true;
      };
      const own = (h: { hole: { opening: Opening; own: boolean } }) => openings.find((o) => h.hole.own && o.id === h.hole.opening.id);
      const added: typeof fresh = [], ids = new Map(fresh.map((s) => [s, found.get(s)?.hole.opening.id]));
      for (const s of fresh) {
        const h = found.get(s), o = h && own(h), { wall: _wall, type: _type, ...size } = s.opening;
        if (!h) added.push(s);
        else if (!o) ctx.notes.push(`"${h.hole.opening.id}" gehört zum Nachbarraum "${h.hole.room.id}" und bleibt dort unverändert.`);
        else {
          const done = (a.openings === 'keep' && put(o, s.index, h.center)) || put({ ...o, ...size }, s.index, s.center);
          if (!done) ctx.notes.push(`"${o.id}" entfällt: An der gescannten Stelle ist kein Platz.`);
        }
      }
      const matched = new Set(found.values());
      for (const h of holes) {
        const o = own(h);
        if (!o || matched.has(h)) continue;
        const index = fit.from.indexOf(h.index);
        ctx.notes.push(index >= 0 && put(o, index, h.center) ? `"${o.id}" hat der Scan nicht erkannt. Die Öffnung bleibt wie bisher.` : `"${o.id}" entfällt: Der Scan zeigt die Öffnung nicht, und an ihrer Stelle ist kein Platz mehr.`);
      }
      for (const s of added) {
        const { wall: _wall, offset: _offset, ...size } = s.opening, before = room.openings.length;
        // Über add_opening, damit neue Öffnungen dieselben Vorgaben bekommen wie sonst auch.
        const L = wallFrame(room, s.index).length, width = Math.min(size.width, L);
        step(ctx, 'add_opening', { ...size, width, offset: Math.max(0, Math.min(s.opening.offset, L - width)), wall: walls[s.index].id });
        ids.set(s, room.openings[before].id);
        ctx.notes.push(`"${room.openings[before].id}" ist neu.`);
      }

      // Die Zählung beginnt weiter bei der bisherigen ersten Wand.
      const first = Math.max(0, walls.findIndex((w) => w.id === old[0].wall.id));
      room.points = [...room.points.slice(first), ...room.points.slice(0, first)];
      room.walls = [...walls.slice(first), ...walls.slice(0, first)];
      placeProjections(ctx, room, scan, walls.map((w) => w.id));
      placePhotos(ctx, room, scan, fit.points, walls.map((w) => w.id), fresh.map((s) => ids.get(s)));
      ctx.notes.push(...scanNotes(scan, walls.map((w) => w.id)));
      ctx.changed.add(room.id);
    },
  }),

  define({
    name: 'update_room',
    title: 'Raum ändern',
    description: 'Ändert Name, Höhe, Dachschrägen, Oberflächen, Sockelleiste oder Lage eines Raums. Nur angegebene Felder ändern sich.',
    input: z.strictObject({
      room: roomRef,
      name: z.string().min(1).max(80).optional(),
      height: meters(1, 20, 'Lichte Raumhöhe.').optional(),
      slopes: z.array(slope).max(8).optional().describe('Ersetzt alle Dachschrägen. Leere Liste = flache Decke.'),
      floor: finish.optional(),
      wallFinish: wallFinish.optional().describe('Oberfläche aller Wände ohne eigene Oberfläche. Ersetzt die bisherige vollständig, auch einen unteren Teil (lower).'),
      ceiling: finish.optional(),
      skirting: skirting.optional(),
      moveTo: vec2.optional().describe('Neue Position der südwestlichen Ecke des umschließenden Rechtecks.'),
      moveBy: vec2.optional().describe('Raum um [dx, dy] verschieben.'),
      rotate: z.number().min(-360).max(360).optional().describe('Raum um seine Mitte drehen, Grad gegen den Uhrzeigersinn.'),
    }),
    run(ctx, a) {
      const room = getRoom(ctx.project, a.room);
      if (a.name) room.name = a.name;
      if (a.height) room.height = a.height;
      if (a.slopes) room.slopes = a.slopes.map((s) => ({ ...s, wall: localWall(room, s.wall) }));
      if (a.floor) room.floor = checkFinish(a.floor, 'floor');
      if (a.wallFinish) room.wallFinish = checkWallFinish(a.wallFinish);
      if (a.ceiling) room.ceiling = checkFinish(a.ceiling, 'ceiling');
      if (a.skirting !== undefined) room.skirting = a.skirting;
      if (a.rotate) {
        const b = bounds(room.points), c: Vec2 = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2], r = (a.rotate * Math.PI) / 180;
        const spin = (q: Vec2) => {
          const d = sub(q, c);
          return add(c, [d[0] * Math.cos(r) - d[1] * Math.sin(r), d[0] * Math.sin(r) + d[1] * Math.cos(r)]).map((v) => round(v, 4)) as Vec2;
        };
        room.points = room.points.map(spin);
        for (const f of room.furniture) { f.position = spin(f.position); f.rotation = turn(f.rotation + a.rotate); }
        for (const m of room.markers) m.position = spin(m.position);
        for (const x of room.photos ?? []) if (x.camera) x.camera = moveCamera(x.camera, r, spin);
      }
      if (a.moveTo || a.moveBy) {
        const b = bounds(room.points), d = a.moveTo ? sub(a.moveTo, [b.minX, b.minY]) : a.moveBy!;
        const shift = (q: Vec2) => add(q, d).map((v) => round(v, 4)) as Vec2;
        room.points = room.points.map(shift);
        for (const x of [...room.furniture, ...room.markers]) x.position = shift(x.position);
        for (const x of room.photos ?? []) if (x.camera) x.camera = moveCamera(x.camera, 0, shift);
      }
      ctx.changed.add(room.id);
    },
  }),

  define({
    name: 'delete_room',
    title: 'Raum löschen',
    description: 'Löscht einen Raum mit allen Wänden, Öffnungen und aufgestellten Möbeln. Mit undo rückgängig zu machen.',
    input: z.strictObject({ room: roomRef }),
    run(ctx, a) {
      const room = getRoom(ctx.project, a.room);
      ctx.project.rooms = ctx.project.rooms.filter((r) => r !== room);
      ctx.changed.add(room.id);
    },
  }),

  define({
    name: 'update_wall',
    title: 'Wand ändern',
    description:
      'Ändert eine Wand. length setzt die Innenlänge und verschiebt dafür die im Uhrzeigersinn folgende Wand. move verschiebt die Wand parallel nach außen (positiv, Raum wird größer) oder innen (negativ). finish setzt eine eigene Oberfläche, z. B. für eine Akzentwand oder Fliesen nur an dieser Wand; mit lower reichen sie bis zu einer Höhe.',
    input: z.strictObject({
      wall: wallRef,
      length: meters(0.05, 100, 'Neue Innenlänge.').optional(),
      move: z.number().min(-50).max(50).optional().describe('Parallelverschiebung in Metern, positiv = nach außen.'),
      thickness: thickness.optional(),
      finish: wallFinish.nullable().optional().describe('Eigene Oberfläche. Sie ersetzt die des Raums vollständig: Ein unterer Teil (lower) muss hier wieder mit angegeben werden. null = wieder wie der Raum.'),
    }),
    run(ctx, a) {
      const { room, wall, index } = getWall(ctx.project, a.wall), n = room.points.length;
      if (a.length !== undefined) {
        const f = wallFrame(room, index), d = mul(f.dir, a.length - f.length);
        keepContents(room, () => keepOpenings(room, () => {
          shiftVertex(room, index + 1, d);
          // Folgewand parallel mitnehmen, damit rechte Winkel erhalten bleiben.
          if (n > 3) shiftVertex(room, index + 2, d);
        }));
      }
      if (a.move) {
        const f = wallFrame(room, index), d = mul(f.inward, -a.move);
        keepContents(room, () => keepOpenings(room, () => {
          shiftVertex(room, index, d);
          shiftVertex(room, index + 1, d);
        }));
      }
      if (a.thickness !== undefined) wall.thickness = a.thickness;
      if (a.finish === null) delete wall.finish;
      else if (a.finish) wall.finish = checkWallFinish(a.finish);
      ctx.changed.add(room.id).add(wall.id);
    },
  }),

  define({
    name: 'add_projection',
    title: 'Vorsprung oder Nische',
    description:
      'Baut in eine Wand einen Vorsprung (z. B. Kaminschacht, Pfeiler) oder eine Nische ein. depth positiv = ragt in den Raum, negativ = Nische nach außen. Die Wand wird dabei geteilt; das linke Stück behält seine ID, die neuen IDs stehen im Ergebnis.',
    input: z.strictObject({
      wall: wallRef,
      offset: meters(0, 100, 'Abstand der linken Kante vom linken Wandende, von innen gesehen. 0 = in der Ecke.'),
      width: meters(0.03, 50, 'Breite entlang der Wand.'),
      depth: z.number().min(-10).max(10).refine((v) => Math.abs(v) >= 0.02, 'depth muss mindestens 0.02 betragen').describe('Tiefe in Metern. Positiv = in den Raum, negativ = Nische.'),
    }),
    run(ctx, a) {
      const { room, wall, index } = getWall(ctx.project, a.wall), L = wallFrame(room, index).length, end = a.offset + a.width;
      if (end > L + EPS) throw new CommandError('projection_outside_wall', `Der Vorsprung endet bei ${round(end)} m, die Wand ist nur ${round(L)} m lang.`);
      const atLeft = a.offset < 0.001, atRight = end > L - 0.001;
      if (atLeft && atRight) throw new CommandError('projection_full_wall', 'Der Vorsprung wäre so breit wie die Wand.', 'Stattdessen update_wall mit move verwenden.');
      const mine = room.openings.filter((o) => o.wall === wall.id);
      for (const o of mine) if (o.offset < end - EPS && o.offset + o.width > a.offset + EPS) throw new CommandError('projection_hits_opening', `Der Vorsprung überdeckt "${o.id}".`);
      const out = -a.depth;
      if (atLeft) {
        // In der linken Ecke: Anfangsecke versetzen, dann zurück auf die Wandflucht.
        const f = wallFrame(room, index);
        const fresh = insertVertices(room, index, [{ s: end, out }, { s: end, out: 0 }]);
        room.points[index] = add(f.start, mul(f.inward, a.depth)).map((v) => round(v, 4)) as Vec2;
        for (const o of mine) { o.wall = fresh[1].id; o.offset = round(o.offset - end, 4); }
        for (const s of room.slopes) if (s.wall === wall.id) s.wall = fresh[1].id;
        ctx.notes.push(`Neue Wände: ${fresh.map((w) => w.id).join(', ')}. "${fresh[1].id}" ist der Rest der ursprünglichen Wand.`);
      } else if (atRight) {
        const f = wallFrame(room, index);
        const next = (index + 1) % room.points.length;
        const moved = add(f.end, mul(f.inward, a.depth)).map((v) => round(v, 4)) as Vec2;
        keepOpenings(room, () => { room.points[next] = moved; });
        // insertVertices rechnet mit der Ausgangswand, deshalb Punkte direkt setzen.
        const p0 = add(f.start, mul(f.dir, a.offset)).map((v) => round(v, 4)) as Vec2;
        const p1 = add(p0, mul(f.inward, a.depth)).map((v) => round(v, 4)) as Vec2;
        const fresh: Wall[] = [];
        for (let i = 0; i < 2; i++) fresh.push({ id: nextId({ ...room, walls: [...room.walls, ...fresh] }, 'w'), thickness: wall.thickness, ...(wall.finish ? { finish: structuredClone(wall.finish) } : {}) });
        room.points.splice(index + 1, 0, p0, p1);
        room.walls.splice(index + 1, 0, ...fresh);
        ctx.notes.push(`Neue Wände: ${fresh.map((w) => w.id).join(', ')}.`);
      } else {
        const fresh = insertVertices(room, index, [{ s: a.offset, out: 0 }, { s: a.offset, out }, { s: end, out }, { s: end, out: 0 }]);
        for (const o of mine) if (o.offset >= end - EPS) { o.wall = fresh[3].id; o.offset = round(o.offset - end, 4); }
        ctx.notes.push(`Neue Wände: ${fresh.map((w) => w.id).join(', ')}. "${fresh[1].id}" ist die Stirnseite, "${fresh[3].id}" der rechte Rest der ursprünglichen Wand.`);
      }
      ctx.changed.add(room.id);
    },
  }),

  define({
    name: 'add_opening',
    title: 'Tür, Fenster oder Durchgang einbauen',
    description:
      'Baut eine Tür, ein Fenster oder einen offenen Durchgang in eine Wand ein. Position von innen gesehen, wahlweise mit offset (von links), offsetRight (von rechts) oder align; ohne Angabe mittig. Maße sind die Maueröffnung einschließlich Rahmen. ' +
      'Standard: Tür 0.885 × 2.01, Fenster 1.20 × 1.35 bei 0.90 Brüstung, Durchgang 1.00 × 2.10. In einer gemeinsamen Wand zweier Räume nur einmal einbauen, die andere Seite wird automatisch ausgespart.',
    input: z.strictObject({ type: z.enum(['door', 'window', 'passage']), wall: wallRef, id: id.optional().describe('Eigener Kurzname, z. B. "balkontuer". Wird zu <raum>.<id>.'), ...openingShared }),
    run(ctx, a) {
      const { room, wall } = getWall(ctx.project, a.wall);
      const { type, wall: _w, id: own, offset, offsetRight, align, ...rest } = a;
      const newId = own ? `${room.id}.${own}` : nextId(room, type);
      if (room.openings.some((o) => o.id === newId) || room.walls.some((w) => w.id === newId)) throw new CommandError('id_taken', `Die ID "${newId}" ist schon vergeben.`);
      const o: Opening = { id: newId, type, wall: wall.id, offset: 0, ...DEFAULTS[type] };
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) (o as any)[k] = v;
      if (type === 'door') {
        if (o.leaves > 2) throw new CommandError('invalid_leaves', 'Türen haben einen oder zwei Flügel.');
        if (a.leaves === undefined && o.width >= 1.3) o.leaves = 2;
      }
      if (type === 'window' && a.leaves === undefined) o.leaves = Math.max(1, Math.min(6, Math.round(o.width / 0.8)));
      placeOpening(room, o, offset === undefined && offsetRight === undefined && !align ? { align: 'center' } : { offset, offsetRight, align });
      room.openings.push(o);
      ctx.changed.add(room.id).add(o.id);
    },
  }),

  define({
    name: 'update_opening',
    title: 'Öffnung ändern',
    description: 'Ändert Lage, Maße oder Aussehen einer Tür, eines Fensters oder Durchgangs. Nur angegebene Felder ändern sich. Mit wall in eine andere Wand desselben Raums versetzen.',
    input: z.strictObject({ opening: openingRef, wall: wallRef.optional(), ...openingShared }),
    run(ctx, a) {
      const { room, opening: o } = getOpening(ctx.project, a.opening);
      const { opening: _o, wall, offset, offsetRight, align, ...rest } = a;
      if (wall) o.wall = localWall(room, wall);
      for (const [k, v] of Object.entries(rest)) if (v !== undefined) (o as any)[k] = v;
      if (o.type === 'door' && o.leaves > 2) throw new CommandError('invalid_leaves', 'Türen haben einen oder zwei Flügel.');
      placeOpening(room, o, { offset, offsetRight, align });
      ctx.changed.add(room.id).add(o.id);
    },
  }),

  define({
    name: 'delete_opening',
    title: 'Öffnung entfernen',
    description: 'Entfernt eine Tür, ein Fenster oder einen Durchgang und schließt die Wand.',
    input: z.strictObject({ opening: openingRef }),
    run(ctx, a) {
      const { room, opening } = getOpening(ctx.project, a.opening);
      room.openings = room.openings.filter((o) => o !== opening);
      ctx.changed.add(room.id).add(opening.id);
    },
  }),

  define({
    name: 'place_asset',
    title: 'Möbel aufstellen',
    description:
      'Stellt ein Modell aus dem Möbelkatalog in einen Raum: an eine Wand (wall mit offset, offsetRight oder align, ohne Angabe mittig; die Rückseite zeigt zur Wand), frei (room mit at und rotation) oder an eine Markierung des Menschen (marker). Katalog-IDs liefert list_assets. ' +
      'Gibt es das Modell noch nicht, erklärt die Fehlermeldung, wie es entsteht. Zusammenstöße mit Wänden, Türen, Dachschrägen und anderen Möbeln stehen in warnings.',
    input: z.strictObject({
      asset: assetRef,
      params: modelParams.describe('Werte einstellbarer Modelle, z. B. {"width": 1.2, "doors": 3}. Welche es gibt, zeigt list_assets unter params. Ohne Angabe gelten die Vorgaben.'),
      version: z.int().min(1).optional().describe('Nur bei importierten GLB-Modellen: Versionsnummer, ohne Angabe die neueste.'),
      id: id.optional().describe('Eigener Kurzname, z. B. "kleiderschrank". Wird zu <raum>.<id>.'),
      wall: wallRef.optional(),
      room: roomRef.optional().describe('Raum-ID, nötig beim freien Aufstellen mit at.'),
      ...furnitureShared,
    }),
    run(ctx, { asset, version, params, id: own, wall, room: ref, ...pos }) {
      // Zuerst das Modell: Fehlt es, ist das der wichtigste Hinweis.
      const model = ctx.assets.choose(asset, { version, params });
      if (!wall && !pos.marker && !(ref && pos.at)) throw new CommandError('position_required', 'Es fehlt, wo das Möbel stehen soll.', 'wall angeben, room zusammen mit at oder marker.');
      const room = wall ? getWall(ctx.project, wall).room : pos.marker ? getMarker(ctx.project, pos.marker).room : getRoom(ctx.project, ref!);
      if (ref && getRoom(ctx.project, ref) !== room) throw wall ? new CommandError('wall_not_found', `Wand "${wall}" gehört nicht zum Raum "${ref}".`) : new CommandError('marker_wrong_room', `Markierung "${pos.marker}" gehört nicht zum Raum "${ref}".`);
      const taken = (s: string) => [...room.walls, ...room.openings, ...room.furniture, ...room.markers].some((x) => x.id === s);
      if (own && taken(`${room.id}.${own}`)) throw new CommandError('id_taken', `Die ID "${room.id}.${own}" ist schon vergeben.`);
      const f: Furniture = { id: own ? `${room.id}.${own}` : unique(`${room.id}.${asset}`, taken), ...model, position: [0, 0], elevation: 0, rotation: 0 };
      placeAnywhere(ctx, room, f, pos, wall);
      room.furniture.push(f);
      ctx.changed.add(room.id).add(f.id);
    },
  }),

  define({
    name: 'update_furniture',
    title: 'Möbel verschieben, drehen oder einstellen',
    description: 'Ändert die Lage eines aufgestellten Möbels, seine einstellbaren Werte (params) oder die Version eines GLB-Modells. Nur angegebene Felder ändern sich. Alles andere an Größe und Aussehen gehört zum Modell: Bei Modellen als Code die Datei in src/models bearbeiten, das wirkt auf alle aufgestellten Exemplare; bei GLB-Modellen mit import_asset eine neue Version anlegen.',
    input: z.strictObject({ furniture: furnitureRef, wall: wallRef.optional().describe('An eine Wand desselben Raums stellen.'), params: modelParams.describe('Einstellbare Werte ändern, nicht genannte bleiben. null stellt die Vorgabe wieder her.'), version: z.int().min(1).optional().describe('Nur bei GLB-Modellen: andere Version aus dem Katalog.'), ...furnitureShared }),
    run(ctx, { furniture: ref, wall, version, params, ...pos }) {
      const { room, furniture: f } = getFurniture(ctx.project, ref);
      if (version !== undefined || params) changeModel(room, f, ctx.assets.choose(f.asset, { version, params, previous: f.params }));
      placeAnywhere(ctx, room, f, pos, wall);
      ctx.changed.add(room.id).add(f.id);
    },
  }),

  define({
    name: 'delete_furniture',
    title: 'Möbel entfernen',
    description: 'Entfernt ein aufgestelltes Möbel aus dem Raum. Das Modell bleibt im Katalog.',
    input: z.strictObject({ furniture: furnitureRef }),
    run(ctx, a) {
      const { room, furniture } = getFurniture(ctx.project, a.furniture);
      room.furniture = room.furniture.filter((f) => f !== furniture);
      ctx.changed.add(room.id).add(furniture.id);
    },
  }),

  define({
    name: 'add_marker',
    title: 'Markierung setzen',
    description: 'Setzt eine Markierung an eine Wand (wall mit offset) oder frei in den Raum (room mit at), jeweils mit height. Markierungen setzt normalerweise der Mensch in der App, um zu zeigen, wo etwas hinsoll; sie erscheinen nicht auf gerenderten Bildern. Als Agent nur verwenden, um dem Menschen Stellen vorzuschlagen.',
    input: z.strictObject({
      note: z.string().trim().max(500).default('').describe('Was hierhin soll, z. B. "Stehlampe mit schwarzem Schirm".'),
      wall: wallRef.optional(),
      offset: meters(0, 100, 'Mit wall: Abstand vom linken Wandende, von innen gesehen.').optional(),
      room: roomRef.optional().describe('Raum-ID, nötig mit at.'),
      at: vec2.optional().describe('Statt wall frei im Raum: [x, y].'),
      height: meters(0, 20, 'Höhe über dem Boden.').default(0),
    }),
    run(ctx, { note, room: ref, ...pos }) {
      if (!pos.wall && !(ref && pos.at)) throw new CommandError('position_required', 'Es fehlt, wo die Markierung sitzen soll.', 'wall zusammen mit offset angeben oder room zusammen mit at.');
      const room = pos.wall ? getWall(ctx.project, pos.wall).room : getRoom(ctx.project, ref!), m: Marker = { id: nextMarkerId(room), note, position: [0, 0], height: 0 };
      if (ref && getRoom(ctx.project, ref) !== room) throw new CommandError('wall_not_found', `Wand "${pos.wall}" gehört nicht zum Raum "${ref}".`);
      placeMarker(room, m, pos);
      room.markers.push(m);
      ctx.changed.add(room.id).add(m.id);
    },
  }),

  define({
    name: 'update_marker',
    title: 'Markierung ändern',
    description: 'Ändert Notiz oder Lage einer Markierung innerhalb ihres Raums. Nur angegebene Felder ändern sich.',
    input: z.strictObject({
      marker: markerRef,
      note: z.string().trim().max(500).optional(),
      wall: wallRef.optional().describe('An diese Wand desselben Raums versetzen, zusammen mit offset.'),
      offset: meters(0, 100, 'Mit wall: Abstand vom linken Wandende, von innen gesehen.').optional(),
      at: vec2.optional().describe('Neue Lage [x, y] im Raum.'),
      height: meters(0, 20, 'Höhe über dem Boden.').optional(),
    }),
    run(ctx, { marker: ref, note, ...pos }) {
      const { room, marker } = getMarker(ctx.project, ref);
      if (note !== undefined) marker.note = note;
      if (Object.values(pos).some((v) => v !== undefined)) placeMarker(room, marker, pos);
      ctx.changed.add(room.id).add(marker.id);
    },
  }),

  define({
    name: 'delete_marker',
    title: 'Markierung entfernen',
    description: 'Entfernt eine Markierung. Nach place_asset oder update_furniture mit marker geschieht das von selbst; sonst aufrufen, wenn der Wunsch an dieser Stelle auf andere Weise erfüllt ist.',
    input: z.strictObject({ marker: markerRef }),
    run(ctx, a) {
      const { room, marker } = getMarker(ctx.project, a.marker);
      room.markers = room.markers.filter((m) => m !== marker);
      ctx.changed.add(room.id).add(marker.id);
    },
  }),

  define({
    name: 'set_daylight',
    title: 'Tageslicht einstellen',
    description: 'Stellt Datum, Uhrzeit, Bewölkung und Standort ein. Der Sonnenstand wird daraus berechnet und fällt entsprechend durch die Fenster.',
    input: z.strictObject({
      month: z.int().min(1).max(12).optional(),
      day: z.int().min(1).max(31).optional(),
      hour: z.number().min(0).max(24).optional().describe('Sonnenzeit in Stunden, 12 = Sonne am höchsten, 14.5 = halb drei.'),
      clouds: z.number().min(0).max(1).optional().describe('0 = klarer Himmel mit harten Schatten, 1 = bedeckt mit weichem Licht.'),
      latitude: z.number().min(-66).max(66).optional().describe('Breitengrad des Standorts, Deutschland 47 bis 55.'),
      north: z.number().min(-360).max(360).optional().describe('Kompassrichtung, in die die +y-Achse des Grundrisses zeigt. 0 = Norden, 90 = Osten.'),
    }),
    run(ctx, { latitude, north, ...d }) {
      for (const [k, v] of Object.entries(d)) if (v !== undefined) (ctx.project.daylight as any)[k] = v;
      if (latitude !== undefined) ctx.project.site.latitude = latitude;
      if (north !== undefined) ctx.project.site.north = ((north % 360) + 360) % 360;
      ctx.changed.add('daylight');
    },
  }),

  define({
    name: 'set_lamp',
    title: 'Deckenlicht einstellen',
    description: 'Schaltet das neutrale Deckenlicht eines Raums. Nützlich für Räume ohne Fenster und für Abendstimmung.',
    input: z.strictObject({
      room: roomRef,
      on: z.boolean().optional(),
      lumens: z.number().min(50).max(20000).optional().describe('Lichtstrom, z. B. 800 = eine 60-W-Birne, 3000 = helles Wohnzimmer.'),
      kelvin: z.number().min(1800).max(8000).optional().describe('Farbtemperatur: 2700 warmweiß, 4000 neutral, 6500 Tageslicht.'),
    }),
    run(ctx, { room: ref, ...v }) {
      const room = getRoom(ctx.project, ref);
      for (const [k, x] of Object.entries(v)) if (x !== undefined) (room.lamp as any)[k] = x;
      ctx.changed.add(room.id);
    },
  }),

  define({
    name: 'set_exposure',
    title: 'Helligkeit korrigieren',
    description: 'Korrigiert die automatische Belichtung in Blendenstufen. +1 = doppelt so hell.',
    input: z.strictObject({ exposure: z.number().min(-4).max(4) }),
    run(ctx, a) {
      ctx.project.exposure = a.exposure;
      ctx.changed.add('exposure');
    },
  }),

  define({
    name: 'rename_project',
    title: 'Projekt umbenennen',
    description: 'Ändert den Namen des geöffneten Projekts.',
    input: z.strictObject({ name: z.string().min(1).max(80) }),
    run(ctx, a) {
      ctx.project.name = a.name;
      ctx.changed.add('project');
    },
  }),
];

export const COMMAND_BY_NAME = new Map(COMMANDS.map((c) => [c.name, c]));

export interface CommandCall {
  command: string;
  args?: unknown;
}

export interface ExecuteResult {
  project: Project;
  changed: string[];
  notes: string[];
  warnings: string[];
}

export function parseArgs<T extends z.ZodType>(schema: T, args: unknown, label: string): z.infer<T> {
  const r = schema.safeParse(args ?? {});
  if (r.success) return r.data;
  const lines = r.error.issues.map((i) => `${i.path.join('.') || label}: ${i.message}`);
  const cm = r.error.issues.some((i) => i.code === 'too_big' && (i as any).origin === 'number');
  throw new CommandError('invalid_arguments', lines.join('; '), cm ? 'Alle Längen sind in Metern anzugeben, nicht in Zentimetern.' : undefined);
}

/** Im Browser gibt es keinen Katalog; dort laufen nur Vorschauen ohne Modellwechsel. */
const NO_ASSETS: AssetLookup = { choose() { throw new CommandError('assets_unavailable', 'Der Möbelkatalog steht hier nicht zur Verfügung.'); }, current: () => null };

/** Führt Befehle atomar aus: Scheitert einer, bleibt das Projekt unverändert. */
export function execute(project: Project, calls: CommandCall[], assets: AssetLookup = NO_ASSETS): ExecuteResult {
  const ctx: Ctx = { project: structuredClone(project), notes: [], changed: new Set(), assets };
  let firstInvalid: CommandError | null = null;
  calls.forEach((call, i) => {
    const at = calls.length > 1 ? `Schritt ${i + 1} (${call.command}): ` : '';
    try {
      const cmd = COMMAND_BY_NAME.get(call.command);
      if (!cmd) throw new CommandError('unknown_command', `Befehl "${call.command}" gibt es nicht.`, `Verfügbar: ${COMMANDS.map((c) => c.name).join(', ')}`);
      cmd.run(ctx, parseArgs(cmd.input, call.args, call.command));
    } catch (e) {
      if (e instanceof CommandError) throw new CommandError(e.code, at + e.message, e.hint);
      throw e;
    }
    // Zwischenstände dürfen ungültig sein, wenn ein späterer Schritt sie behebt.
    try {
      validate(ctx.project);
      firstInvalid = null;
    } catch (e) {
      if (!(e instanceof CommandError)) throw e;
      firstInvalid ??= new CommandError(e.code, at + e.message, e.hint);
    }
  });
  if (firstInvalid) throw firstInvalid;
  const warnings = validate(ctx.project);
  ctx.project.revision = project.revision + 1;
  return { project: ctx.project, changed: [...ctx.changed], notes: ctx.notes, warnings };
}


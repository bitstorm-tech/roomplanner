import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { COMMANDS, CommandError, execute, type CommandCall } from '../shared/commands.ts';
import { MATERIALS } from '../shared/materials.ts';
import { describeProject, summarize } from '../shared/describe.ts';
import { resolveView, type ViewSpec } from '../shared/camera.ts';
import { cameraOf, findPhoto, flatSurface, photoPose } from '../shared/photo.ts';
import { round, signedArea } from '../shared/geometry.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { blenderGuide, codeGuide, GUIDE, missingAssetHint } from '../shared/guide.ts';
import type { AssetInfo } from '../shared/assets.ts';
import { findBlender, type Assets } from './assets.ts';
import { isHome, type HomeScan, type Scan } from '../shared/scan.ts';
import type { Store } from './store.ts';
import type { Clients } from './clients.ts';
import { flatten, SCAN_LIMIT, sideBySide, type Photos } from './photos.ts';

export interface ToolResult {
  data: Record<string, unknown>;
  image?: Buffer;
  /** Art des Bilds, ohne Angabe PNG. */
  imageType?: string;
}
export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodType;
  readOnly: boolean;
  destructive?: boolean;
  run: (args: any) => Promise<ToolResult>;
}

const vec3 = z.tuple([z.number(), z.number(), z.number()]);
const viewShape = {
  view: z
    .enum(['room', 'overview', 'wall', 'top', 'custom'])
    .default('room')
    .describe('room = Blick aus einer Zimmerecke in Augenhöhe, overview = Modell schräg von oben ohne Decke, top = senkrecht von oben, wall = frontal auf eine Wand, custom = freie Kamera.'),
  room: z.string().optional().describe('Raum-ID für room, overview und top. Ohne Angabe der erste Raum bzw. alle Räume.'),
  wall: z.string().optional().describe('Wand-ID für view "wall".'),
  corner: z.int().min(0).optional().describe('Nur room: Index der Ecke, in der die Kamera steht. Ohne Angabe die beste.'),
  azimuth: z.number().optional().describe('Nur overview: Grad, aus denen geschaut wird. 180 = von Süden, 270 = von Westen.'),
  position: vec3.optional().describe('Nur custom: Kamera [x, y, z] in Metern, z = Höhe.'),
  target: vec3.optional().describe('Nur custom: Blickziel [x, y, z].'),
  fov: z.number().min(10).max(110).optional().describe('Senkrechter Bildwinkel in Grad.'),
};
const QUALITY = { draft: 16, photo: 96, final: 400 } as const;

/** Liest geänderte Modelldateien ein und bringt aufgestellte Möbel auf den neuen Stand. */
export async function updateModels(assets: Assets, store: Store) {
  if (!(await assets.refresh())) return;
  await store.refreshAssets();
  assets.onChange();
}

const source = (file: string) => fs.readFile(path.resolve(import.meta.dir, '../src', file), 'utf8');

/** Alle Werkzeuge. REST, OpenAPI und MCP werden hieraus erzeugt. */
export function createTools(store: Store, clients: Clients, assets: Assets, photos: Photos): Tool[] {
  const after = (r: { changed: string[]; notes: string[]; warnings: string[] }): ToolResult => ({
    data: { ok: true, revision: store.project.revision, changed: r.changed, notes: r.notes, warnings: r.warnings, rooms: summarize(store.project) },
  });
  const state = (): ToolResult => ({ data: { ok: true, project: { id: store.project.id, name: store.project.name }, revision: store.project.revision, rooms: summarize(store.project) } });

  const brief = (m: AssetInfo) => ({
    id: m.id, name: m.name, description: m.description, size: { width: m.size[0], depth: m.size[1], height: m.size[2] }, source: m.source, files: assets.files(m),
    ...(m.footprint ? { footprint: m.footprint } : {}),
    ...(typeof m.version === 'string' ? { params: m.params } : { version: m.version, versions: assets.versions(m.id) }),
  });

  /** Liest eine Datei der iPhone-App von diesem Rechner. */
  const readFile = async (file: string): Promise<Scan | HomeScan> => {
    const size = path.isAbsolute(file) ? await fs.stat(file).then((s) => (s.isFile() ? s.size : null), () => null) : null;
    if (size === null) throw new CommandError('file_not_found', `Die Datei "${file}" gibt es nicht.`, 'Absoluten Pfad angeben.');
    if (size > SCAN_LIMIT) throw new CommandError('invalid_scan', 'Die Datei ist zu groß für einen Raumscan.');
    return photos.read(await fs.readFile(file));
  };
  const filePath = z.string().describe('Absoluter Pfad der Datei.');
  const importHome = COMMANDS.find((c) => c.name === 'import_home')!;

  const tools: Tool[] = [
    { name: 'get_guide', title: 'Anleitung', description: 'Kurzanleitung mit Konventionen und empfohlenem Ablauf. Vor der ersten Änderung lesen.', input: z.strictObject({}), readOnly: true, run: async () => ({ data: { guide: GUIDE } }) },
    {
      name: 'get_scene',
      title: 'Szene lesen',
      description: 'Liefert das geöffnete Projekt vollständig mit allen abgeleiteten Maßen: Wandlängen, Himmelsrichtungen, Flächen, Nachbarwände, Öffnungen, freie Wandabschnitte, Möbel und die Markierungen des Menschen (markers), an denen etwas platziert werden soll.',
      input: z.strictObject({ room: z.string().optional().describe('Nur diesen Raum ausgeben.') }),
      readOnly: true,
      run: async (a) => {
        const d = describeProject(store.project);
        return { data: a.room ? { ...d, rooms: d.rooms.filter((r) => r.id === a.room) } : d };
      },
    },
    {
      name: 'list_materials',
      title: 'Materialien',
      description: 'Listet alle Oberflächen für Boden, Wand und Decke. Fliesen nennen unter tiles ihre Vorgaben für Format, Fuge, Verband und Glanz; jeder Wert lässt sich in der Oberfläche ändern.',
      input: z.strictObject({ surface: z.enum(['floor', 'wall', 'ceiling']).optional() }),
      readOnly: true,
      run: async (a) => ({ data: { materials: MATERIALS.filter((m) => !a.surface || m.kinds.includes(a.surface)).map(({ id, name, description, kinds, color, tiles }) => ({ id, name, description, surfaces: kinds, defaultColor: color, ...(tiles ? { tiles } : {}) })) } }),
    },
    {
      name: 'list_assets',
      title: 'Möbelkatalog durchsuchen',
      description: 'Durchsucht den gemeinsamen Katalog der Möbelmodelle. Vor jedem Aufstellen eines Möbels aufrufen. assets passt zu Suchwort und Maßen, similar nur teilweise. size nennt die Maße mit den Vorgaben; params zeigt, was sich beim Aufstellen einstellen lässt. broken nennt Modelldateien mit Mängeln. Fehlt das gesuchte Möbel, erklärt nextStep, wie das Modell entsteht.',
      input: z.strictObject({
        query: z.string().max(200).optional().describe('Suchwörter aus Name oder Beschreibung, z. B. "schrank eiche".'),
        size: z.strictObject({ width: z.number().positive().optional(), depth: z.number().positive().optional(), height: z.number().positive().optional() }).optional().describe('Gemessene Maße in Metern. Treffer sind Modelle mit höchstens 3 cm Abweichung und solche, deren Maß sich über params einstellen lässt.'),
      }),
      readOnly: true,
      run: async (a) => {
        const { matches, similar } = assets.search(a.query, a.size), broken = assets.broken();
        return { data: { assets: matches.map(brief), similar: similar.map(brief), ...(broken.length ? { broken } : {}), nextStep: matches.length ? 'Ist es wirklich das gesuchte Möbel, mit place_asset aufstellen, abweichende Maße und Farben über params. Sonst get_asset_guide lesen und es modellieren.' : missingAssetHint(assets.models.dir, similar.map((m) => m.id)) } };
      },
    },
    {
      name: 'get_asset_guide',
      title: 'Anleitung für neue Möbelmodelle',
      description: 'Erklärt, wie ein fehlendes Möbel als TypeScript-Datei entsteht, mit Baukasten und Beispiel. Vor dem Modellieren lesen. kind "blender" beschreibt den Nebenweg über Blender für weiche und frei geformte Möbel.',
      input: z.strictObject({ kind: z.enum(['code', 'blender']).default('code').describe('code = TypeScript-Datei, der Normalfall. blender = GLB-Modell für Sofas, Kissen, geschwungene Formen.') }),
      readOnly: true,
      run: async (a) => ({ data: { guide: a.kind === 'blender' ? blenderGuide(findBlender()) : codeGuide(assets.models.dir, await source('render/defineModel.ts'), await source('example/kleiderschrank.ts')) } }),
    },
    {
      name: 'import_asset',
      title: 'GLB-Modell in den Katalog aufnehmen',
      description: 'Nur für GLB-Dateien, etwa aus Blender oder vom Hersteller. Möbel als TypeScript-Datei brauchen keinen Import. Prüft die Datei auf diesem Rechner und nimmt sie in den gemeinsamen Katalog auf. Danach steht das Möbel in allen Projekten und für alle Agenten bereit. Nur Modelle echter Möbel nach Maß, keine Platzhalter. Bei Mängeln nennt der Fehler alle auf einmal. Vorher get_asset_guide mit kind "blender" lesen.',
      input: z.strictObject({
        file: z.string().describe('Absoluter Pfad der GLB-Datei.'),
        name: z.string().min(1).max(80).describe('Name des Möbels, z. B. "Kleiderschrank Eiche".'),
        description: z.string().min(1).max(500).describe('Woran man es erkennt: Art, Aufteilung, Material, Farbe, Besonderheiten. Danach wird gesucht.'),
        size: z.strictObject({ width: z.number().min(0.01).max(20), depth: z.number().min(0.01).max(20), height: z.number().min(0.01).max(20) }).describe('Gemessene Gesamtmaße des echten Möbels in Metern, einschließlich Griffen und Füßen. Das Modell muss auf 1 cm genau passen.'),
        footprint: z.strictObject({
          points: z.array(z.tuple([z.number(), z.number()])).min(3).max(128).describe('Streng konvexe Kontur im Uhrzeigersinn von oben. Lokale [x, z] in Metern ab Mitte der Rückseite, x nach rechts, z nach vorne. Startpunkt nur einmal angeben.'),
          frontEdge: z.int().nonnegative().describe('Index der ersten Ecke der Frontkante, gezählt ab 0.'),
        }).optional().describe('Eigene Stellfläche für Grundriss und Kollisionen, etwa für einen Eckschrank. Standard ist das Rechteck aus size.'),
        source: z.string().min(1).max(500).describe('Woher Maße und Aussehen stammen, z. B. "Aufmaß und drei Fotos des Nutzers" oder "Herstellerangaben".'),
        sourceFile: z.string().optional().describe('Absoluter Pfad des Blender-Skripts (.py) oder der .blend-Datei. Wird für spätere Varianten aufbewahrt.'),
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'Nur Kleinbuchstaben, Ziffern und -').optional().describe('Katalog-ID. Ohne Angabe aus dem Namen gebildet.'),
        newVersion: z.boolean().default(false).describe('true = überarbeitete Fassung eines vorhandenen Modells. Aufgestellte Möbel behalten ihre Version, bis update_furniture sie wechselt.'),
      }),
      readOnly: false,
      run: async (a) => {
        const { meta, warnings } = await assets.import(a);
        return { data: { ok: true, asset: brief({ ...meta, params: {} }), triangles: meta.triangles, materials: meta.materials, warnings, nextStep: `Mit place_asset (asset "${meta.id}") aufstellen, dann mit render_view neben die Fotos des echten Möbels halten und Abweichungen als neue Version beheben.` } };
      },
    },
    {
      name: 'delete_asset',
      title: 'GLB-Modell aus dem Katalog löschen',
      description: 'Entfernt ein importiertes GLB-Modell mit allen Versionen für alle Projekte aus dem Katalog. Nur auf ausdrücklichen Wunsch des Menschen verwenden; undo macht es nicht rückgängig. Geht nur, wenn es nirgends mehr aufgestellt ist. Die Dateien bleiben im Unterordner "geloescht" erhalten.',
      input: z.strictObject({ asset: z.string().describe('Katalog-ID aus list_assets.') }),
      readOnly: false,
      destructive: true,
      run: async (a) => ({ data: { ok: true, movedTo: await assets.delete(a.asset, await store.all()) } }),
    },
    {
      name: 'read_scan',
      title: 'Raumscan lesen',
      description: 'Liest eine Datei der iPhone-App "Raumscan" (*.raumscan, auch ältere *.raumscan.json) von diesem Rechner. Das Ergebnis scan unverändert an import_scan, replace_with_scan oder create_project weitergeben. Enthält die Datei eine Wohnung, nennt home ihre Räume: alle zusammen übernimmt import_home oder create_project mit file, einen einzelnen liefert read_scan mit room als scan. Die Fotos aus der Datei gehören danach zum Raum, get_photo zeigt sie.',
      input: z.strictObject({ file: filePath, room: z.int().min(1).optional().describe('Nur bei einer Wohnung: Nummer des Raums aus home, gezählt ab 1.') }),
      readOnly: true,
      run: async (a) => {
        const scan = await readFile(a.file);
        if (!isHome(scan)) return { data: { scan } };
        if (a.room) {
          if (a.room > scan.rooms.length) throw new CommandError('room_not_found', `Die Datei enthält nur ${scan.rooms.length} Räume.`);
          return { data: { scan: scan.rooms[a.room - 1].scan } };
        }
        // Ohne die Einzelheiten: Alle Räume mit Fotos wären sehr viel Text, den import_home mit file nicht braucht.
        return { data: { home: { name: scan.name, rooms: scan.rooms.map(({ scan: s }, i) => ({ room: i + 1, name: s.name, area: round(Math.abs(signedArea(s.corners)), 2), height: s.height, openings: s.openings?.length ?? 0, photos: s.photos?.length ?? 0 })) }, nextStep: 'Neues Projekt: create_project mit file. Ins geöffnete Projekt: import_home mit file. Einen vorhandenen Raum ersetzen: read_scan mit room, dann replace_with_scan.' } };
      },
    },
    {
      name: 'get_photo',
      title: 'Foto ansehen',
      description: 'Zeigt ein Foto des echten Raums aus einem Raumscan. Welche es gibt und welche Flächen sie zeigen, steht in get_scene unter photos. Mit surface kommt es entzerrt: die Fläche von vorn mit einem Raster in Metern (fein alle 10 cm, kräftig alle 50 cm), an dem sich Fliesenformat, Höhe eines Belags und Lage von Fenstern ablesen lassen. Was vor der Fläche steht, etwa eine Vorwand, erscheint dort verzerrt.',
      input: z.strictObject({ file: z.string().describe('Dateiname aus get_scene.'), surface: z.string().optional().describe('Entzerrt auf diese Fläche: floor, ceiling, eine Wand-ID oder die ID einer Öffnung. Nur bei Fotos mit camera: true.'), room: z.string().optional().describe('Nur nötig, wenn dasselbe Foto zu mehreren Räumen gehört.'), size: z.int().min(200).max(2048).default(1280).describe('Längste Seite in Bildpunkten.') }),
      readOnly: true,
      run: async (a) => {
        if (a.surface) {
          const hit = findPhoto(store.project, a.file, a.room ?? store.project.rooms.find((r) => [...r.walls, ...r.openings].some((x) => x.id === a.surface))?.id), surface = flatSurface(hit.room, a.surface);
          const flat = await flatten(await photos.image(a.file), cameraOf(hit), surface, a.size);
          if (!flat) throw new CommandError('surface_not_visible', `Auf diesem Foto ist "${a.surface}" nicht zu sehen.`, `Es zeigt: ${hit.photo.surfaces.join(', ')}`);
          const [x, y] = [flat.part.a, flat.part.b].map((v) => v.map((n) => round(n)));
          return { data: { room: hit.room.id, surface: a.surface, axes: surface.axes, shown: { x, y } }, image: flat.image, imageType: 'image/jpeg' };
        }
        return {
        data: { rooms: store.project.rooms.flatMap((r) => (r.photos ?? []).filter((p) => p.file === a.file).map((p) => ({ room: r.id, surfaces: p.surfaces, ...(p.camera ? { camera: p.camera } : {}) }))) },
        image: await photos.image(a.file, a.size),
        imageType: 'image/jpeg',
        };
      },
    },
    {
      name: 'compare_photo',
      title: 'Foto mit dem Modell vergleichen',
      description: 'Berechnet das Modell aus genau der Kameraposition eines Fotos und stellt beide nebeneinander: links das Foto, rechts das Modell. Zum Prüfen von Oberflächen, Höhen, Türen und Fenstern. Geht nur bei Fotos mit camera: true und braucht ein geöffnetes Browserfenster der App. Das Licht ist verschieden, also Muster, Maße und Farbverhältnisse vergleichen, nicht die Helligkeit.',
      input: z.strictObject({
        file: z.string().describe('Dateiname aus get_scene.'),
        room: z.string().optional().describe('Nur nötig, wenn dasselbe Foto zu mehreren Räumen gehört.'),
        size: z.int().min(300).max(1600).default(1000).describe('Längste Seite jedes der beiden Bilder in Bildpunkten.'),
        quality: z.enum(['draft', 'photo', 'final']).default('draft'),
      }),
      readOnly: true,
      run: async (a) => {
        const hit = findPhoto(store.project, a.file, a.room), c = cameraOf(hit), k = a.size / Math.max(...c.size), [width, height] = c.size.map((v) => Math.round(v * k)), revision = store.project.revision;
        const image = await clients.render({ pose: photoPose(c), width, height, samples: QUALITY[a.quality as keyof typeof QUALITY], cutaway: false, furniture: true });
        return { data: { revision, room: hit.room.id, surfaces: hit.photo.surfaces, left: 'Foto', right: 'Modell' }, image: await sideBySide(await photos.image(a.file, a.size), image, width, height), imageType: 'image/jpeg' };
      },
    },
    {
      name: 'import_home',
      title: importHome.title,
      description: importHome.description,
      input: z.strictObject({ file: filePath.optional(), scan: z.record(z.string(), z.unknown()).optional().describe('Statt file: Inhalt der Datei, wie ihn der Browser liest.') }),
      readOnly: false,
      run: async (a) => {
        if (!a.file === !a.scan) throw new CommandError('file_required', 'Entweder file oder scan angeben.');
        const scan = a.scan ?? (await readFile(a.file));
        if (!isHome(scan)) throw new CommandError('invalid_scan', 'Die Datei enthält einen einzelnen Raum.', 'read_scan und import_scan verwenden.');
        return after(await store.run([{ command: 'import_home', args: { scan } }]));
      },
    },
    ...COMMANDS.filter((c) => c !== importHome).map((c): Tool => ({
      name: c.name,
      title: c.title,
      description: c.description,
      input: c.input,
      readOnly: false,
      destructive: c.name.startsWith('delete'),
      run: async (args) => after(await store.run([{ command: c.name, args }])),
    })),
    {
      name: 'apply_batch',
      title: 'Mehrere Befehle ausführen',
      description: `Führt mehrere Befehle der Reihe nach atomar aus: Scheitert einer, bleibt alles unverändert. Ideal, um einen ganzen Raum in einem Schritt zu bauen. Mögliche Befehle: ${COMMANDS.map((c) => c.name).join(', ')}. Die args entsprechen den gleichnamigen Werkzeugen.`,
      input: z.strictObject({
        commands: z.array(z.strictObject({ command: z.enum(COMMANDS.map((c) => c.name) as [string, ...string[]]), args: z.record(z.string(), z.unknown()).default({}) })).min(1).max(500),
        dryRun: z.boolean().default(false).describe('Nur prüfen, nichts ändern.'),
      }),
      readOnly: false,
      run: async (a: { commands: CommandCall[]; dryRun: boolean }) => {
        if (!a.dryRun) return after(await store.run(a.commands));
        const r = execute(store.project, a.commands, store.assets);
        return { data: { ok: true, dryRun: true, changed: r.changed, notes: r.notes, warnings: r.warnings, rooms: summarize(r.project) } };
      },
    },
    { name: 'undo', title: 'Rückgängig', description: 'Macht die letzte Änderung (einen Befehl oder eine ganze Batch-Liste) rückgängig.', input: z.strictObject({}), readOnly: false, run: async () => { await store.undo(); return state(); } },
    { name: 'redo', title: 'Wiederholen', description: 'Stellt die zuletzt rückgängig gemachte Änderung wieder her.', input: z.strictObject({}), readOnly: false, run: async () => { await store.redo(); return state(); } },
    {
      name: 'get_floorplan',
      title: 'Grundriss als Bild',
      description: 'Zeichnet den bemaßten Grundriss mit Raum-, Wand- und Öffnungs-IDs, Möbelumrissen samt Frontkante und Markierungen als PNG. Braucht kein Browserfenster. Ideal zum Prüfen der Geometrie.',
      input: z.strictObject({ width: z.int().min(300).max(3000).default(1200) }),
      readOnly: true,
      run: async (a) => ({ data: { revision: store.project.revision }, image: await sharp(Buffer.from(floorplanSvg(store.project, a.width))).png().toBuffer() }),
    },
    {
      name: 'render_view',
      title: 'Fotorealistisches Bild rendern',
      description: 'Rendert das aktuelle Projekt per Path-Tracing als Bild. Braucht ein geöffnetes Browserfenster der App. quality: draft in rund 10 Sekunden, photo als guter Standard (bei 1280 × 800 unter einer Minute), final für höchste Qualität (mehrere Minuten).',
      input: z.strictObject({
        ...viewShape,
        width: z.int().min(128).max(3840).default(1280),
        height: z.int().min(128).max(2160).default(800),
        quality: z.enum(['draft', 'photo', 'final']).default('photo'),
        samples: z.int().min(1).max(5000).optional().describe('Strahlen je Pixel, überschreibt quality.'),
        furniture: z.boolean().default(true).describe('false zeigt den nackten Raum ohne Möbel.'),
      }),
      readOnly: true,
      run: async ({ width, height, quality, samples, furniture, ...spec }) => {
        const pose = resolveView(store.project, { ...(spec as ViewSpec), aspect: width / height });
        const n = samples ?? QUALITY[quality as keyof typeof QUALITY];
        const image = await clients.render({ pose, width, height, samples: n, cutaway: !pose.inside, furniture });
        return { data: { revision: store.project.revision, camera: pose, samples: n }, image };
      },
    },
    {
      name: 'show_view',
      title: 'Ansicht in der App zeigen',
      description: 'Bewegt die Kamera in den geöffneten App-Fenstern, um dem Menschen etwas zu zeigen.',
      input: z.strictObject(viewShape),
      readOnly: false,
      run: async (spec) => {
        const pose = resolveView(store.project, spec as ViewSpec);
        clients.broadcast('view', pose);
        return { data: { ok: true, camera: pose, windows: clients.count } };
      },
    },
    { name: 'list_projects', title: 'Projekte auflisten', description: 'Listet alle gespeicherten Projekte.', input: z.strictObject({}), readOnly: true, run: async () => ({ data: { open: store.project.id, projects: await store.list() } }) },
    { name: 'create_project', title: 'Projekt anlegen', description: 'Legt ein Projekt an und öffnet es. Das bisherige bleibt gespeichert. Mit file oder scan entstehen gleich die Räume aus einer Datei der iPhone-App.', input: z.strictObject({ name: z.string().min(1).max(80), file: filePath.optional(), scan: z.record(z.string(), z.unknown()).optional().describe('Statt file: unveränderter Inhalt aus read_scan.') }), readOnly: false, run: async (a) => { const r = await store.create(a.name, a.scan ?? (a.file === undefined ? undefined : await readFile(a.file))); return r ? { data: { ...after(r).data, project: state().data.project } } : state(); } },
    { name: 'open_project', title: 'Projekt öffnen', description: 'Öffnet ein gespeichertes Projekt. Der Verlauf für undo beginnt danach neu.', input: z.strictObject({ id: z.string() }), readOnly: false, run: async (a) => { await store.open(a.id); return state(); } },
    {
      name: 'duplicate_project',
      title: 'Projekt duplizieren',
      description: 'Kopiert ein Projekt und öffnet die Kopie. Gut, um eine Variante auszuprobieren, ohne das Original zu verändern.',
      input: z.strictObject({ id: z.string().optional().describe('Projekt-ID aus list_projects. Ohne Angabe das geöffnete Projekt.'), name: z.string().min(1).max(80).optional().describe('Name der Kopie. Ohne Angabe "<Name> (Kopie)".') }),
      readOnly: false,
      run: async (a) => { await store.duplicate(a.id, a.name); return state(); },
    },
    {
      name: 'delete_project',
      title: 'Projekt löschen',
      description: 'Entfernt ein Projekt aus der Liste. Nur auf ausdrücklichen Wunsch des Menschen verwenden; undo macht es nicht rückgängig. Die Datei bleibt im Unterordner "geloescht" des Datenordners erhalten. War das Projekt geöffnet, öffnet sich ein anderes.',
      input: z.strictObject({ id: z.string().describe('Projekt-ID aus list_projects.') }),
      readOnly: false,
      destructive: true,
      run: async (a) => { const file = await store.delete(a.id); const r = state(); return { data: { ...r.data, movedTo: file } }; },
    },
  ];
  // Modelldateien entstehen neben der App. Vor jedem Werkzeug nachsehen, damit ein Agent nie mit einem alten Stand arbeitet.
  return tools.map((t) => ({ ...t, run: async (args) => { await updateModels(assets, store); return t.run(args); } }));
}

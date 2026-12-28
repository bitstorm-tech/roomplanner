import sharp from 'sharp';
import { z } from 'zod';
import { COMMANDS, execute, type CommandCall } from '../shared/commands.ts';
import { MATERIALS } from '../shared/materials.ts';
import { describeProject, summarize } from '../shared/describe.ts';
import { resolveView, type ViewSpec } from '../shared/camera.ts';
import { floorplanSvg } from '../shared/floorplan.ts';
import { GUIDE } from '../shared/guide.ts';
import type { Store } from './store.ts';
import type { Clients } from './clients.ts';

export interface ToolResult {
  data: Record<string, unknown>;
  image?: Buffer;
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

/** Alle Werkzeuge. REST, OpenAPI und MCP werden hieraus erzeugt. */
export function createTools(store: Store, clients: Clients): Tool[] {
  const after = (r: { changed: string[]; notes: string[]; warnings: string[] }): ToolResult => ({
    data: { ok: true, revision: store.project.revision, changed: r.changed, notes: r.notes, warnings: r.warnings, rooms: summarize(store.project) },
  });
  const state = (): ToolResult => ({ data: { ok: true, project: { id: store.project.id, name: store.project.name }, revision: store.project.revision, rooms: summarize(store.project) } });

  const tools: Tool[] = [
    { name: 'get_guide', title: 'Anleitung', description: 'Kurzanleitung mit Konventionen und empfohlenem Ablauf. Vor der ersten Änderung lesen.', input: z.strictObject({}), readOnly: true, run: async () => ({ data: { guide: GUIDE } }) },
    {
      name: 'get_scene',
      title: 'Szene lesen',
      description: 'Liefert das geöffnete Projekt vollständig mit allen abgeleiteten Maßen: Wandlängen, Himmelsrichtungen, Flächen, Nachbarwände, Öffnungen und freie Wandabschnitte.',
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
      description: 'Listet alle Oberflächen für Boden, Wand und Decke.',
      input: z.strictObject({ surface: z.enum(['floor', 'wall', 'ceiling']).optional() }),
      readOnly: true,
      run: async (a) => ({ data: { materials: MATERIALS.filter((m) => !a.surface || m.kinds.includes(a.surface)).map(({ id, name, description, kinds, color }) => ({ id, name, description, surfaces: kinds, defaultColor: color })) } }),
    },
    ...COMMANDS.map((c): Tool => ({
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
        const r = execute(store.project, a.commands);
        return { data: { ok: true, dryRun: true, changed: r.changed, notes: r.notes, warnings: r.warnings, rooms: summarize(r.project) } };
      },
    },
    { name: 'undo', title: 'Rückgängig', description: 'Macht die letzte Änderung (einen Befehl oder eine ganze Batch-Liste) rückgängig.', input: z.strictObject({}), readOnly: false, run: async () => { await store.undo(); return state(); } },
    { name: 'redo', title: 'Wiederholen', description: 'Stellt die zuletzt rückgängig gemachte Änderung wieder her.', input: z.strictObject({}), readOnly: false, run: async () => { await store.redo(); return state(); } },
    {
      name: 'get_floorplan',
      title: 'Grundriss als Bild',
      description: 'Zeichnet den bemaßten Grundriss mit Raum-, Wand- und Öffnungs-IDs als PNG. Braucht kein Browserfenster. Ideal zum Prüfen der Geometrie.',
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
      }),
      readOnly: true,
      run: async ({ width, height, quality, samples, ...spec }) => {
        const pose = resolveView(store.project, { ...(spec as ViewSpec), aspect: width / height });
        const n = samples ?? QUALITY[quality as keyof typeof QUALITY];
        const image = await clients.render({ pose, width, height, samples: n, cutaway: !pose.inside });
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
    { name: 'create_project', title: 'Projekt anlegen', description: 'Legt ein leeres Projekt an und öffnet es. Das bisherige bleibt gespeichert.', input: z.strictObject({ name: z.string().min(1).max(80) }), readOnly: false, run: async (a) => { await store.create(a.name); return state(); } },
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
  return tools;
}

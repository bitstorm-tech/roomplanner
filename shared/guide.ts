/** Alle Texte für Agenten an einer Stelle, damit Anleitung, Suche und Fehlermeldungen dasselbe sagen. */

const ASSET_RULE = 'Möbel immer zuerst mit list_assets suchen. Fehlt eines, get_asset_guide lesen, es nach den echten Maßen in Blender modellieren und mit import_asset aufnehmen. Keine Platzhalter und keine ähnlichen Modelle ohne Rückfrage.';

/** Nächster Schritt, wenn ein Möbel im Katalog fehlt. Steht in list_assets und in der Fehlermeldung von place_asset. */
export function missingAssetHint(blender: string | null, similar: string[] = []): string {
  return [
    similar.length ? `Ähnlich, aber nur nach Rückfrage beim Menschen verwenden: ${similar.join(', ')}.` : '',
    'Das Möbel muss erst modelliert werden: 1. get_asset_guide lesen. 2. Den Menschen nach fehlenden Maßen und Fotos fragen, nicht raten. 3. In Blender modellieren und als GLB exportieren. 4. import_asset. 5. place_asset.',
    blender ? `Blender liegt auf diesem Rechner unter ${blender}.` : 'Blender wurde auf diesem Rechner nicht gefunden.',
    'Kannst du Blender nicht ausführen, stelle keinen Ersatz auf, sondern sage dem Menschen, welches Modell fehlt.',
  ].filter(Boolean).join(' ');
}

/** Kurzanleitung: MCP-Instructions, /llms.txt und get_guide. */
export const GUIDE = `# Raumplaner – Anleitung für Agenten

Du modellierst reale Räume. Der Mensch sieht jede Änderung sofort in der geöffneten Web-App.

## Konventionen
- Alle Längen in Metern (412 cm = 4.12), Winkel in Grad.
- Grundriss: x nach Osten, y nach Norden, z nach oben.
- Raummaße sind lichte Innenmaße. Wanddicken werden nach außen angetragen.
- Wände heißen <raum>.w1, .w2 … im Uhrzeigersinn. Bei Rechtecken: w1 West, w2 Nord, w3 Ost, w4 Süd.
- "Links" und "rechts" an einer Wand gelten immer von innen auf die Wand gesehen. offset zählt von links.

## Empfohlener Ablauf
1. get_scene lesen: Was ist schon da?
2. create_room. Bei einem Aufmaß vor Ort walls verwenden: Wand für Wand im Uhrzeigersinn, turn 90 für normale Ecken, -90 für vorspringende.
3. Weitere Räume mit attachTo an eine vorhandene Wand setzen.
4. add_opening für Türen, Fenster und Durchgänge, add_projection für Schächte, Pfeiler und Nischen, slopes für Dachschrägen.
5. Oberflächen mit update_room und update_wall setzen; Auswahl über list_materials.
6. Möbel: list_assets, dann place_asset. ${ASSET_RULE}
7. get_floorplan ansehen und Maße prüfen, danach render_view für das fotorealistische Bild.

## Gut zu wissen
- apply_batch führt viele Befehle atomar aus: alles oder nichts. Vergib dabei bei create_room eine id, damit spätere Schritte darauf verweisen können.
- Jede Antwort enthält changed, notes, warnings und eine Kurzfassung der Räume. Fehler nennen code, message und meist einen hint mit gültigen Werten.
- Mehrere Projekte: list_projects, create_project, open_project, duplicate_project, rename_project, delete_project. Es ist immer genau eines geöffnet, für alle Fenster und Agenten gemeinsam; alle anderen Werkzeuge wirken darauf.
- undo macht den letzten Befehl oder die letzte Batch-Liste vollständig rückgängig.
- Aufgestellte Möbel haben eigene IDs wie <raum>.<name>; mit update_furniture verschieben, mit delete_furniture entfernen. Der Katalog gilt für alle Projekte.
- render_view braucht ein geöffnetes Browserfenster der App. get_floorplan funktioniert immer.
- Fehlen dir Maße, frage den Menschen, statt zu raten: Wandlängen, Raumhöhe, Lage und Größe von Türen und Fenstern, Brüstungshöhe, Himmelsrichtung.
`;

const EXAMPLE = `# Beispiel: zeigt Aufbau und Export. Maße, Aufteilung und Materialien durch die des echten Möbels ersetzen.
import bpy, bmesh, math, sys

W, D, H = 1.000, 0.600, 2.000          # Gesamtmaße in Metern, D einschließlich Griff
T, FRONT, GAP, HANDLE = 0.019, 0.019, 0.003, 0.030
BASE = 0.080                           # Sockelhöhe
OUT = sys.argv[sys.argv.index("--") + 1]

bpy.ops.wm.read_factory_settings(use_empty=True)

def material(name, color, roughness, metallic=0.0, image=None, tile=1.0):
    """color: linear RGB. image: Pfad einer Textur, tile: Meter, die eine Kachel abdeckt."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, l = m.node_tree.nodes, m.node_tree.links
    p = next(x for x in n if x.type == "BSDF_PRINCIPLED")
    p.inputs["Base Color"].default_value = (*color, 1)
    p.inputs["Roughness"].default_value = roughness
    p.inputs["Metallic"].default_value = metallic
    if image:
        t, mp, uv = n.new("ShaderNodeTexImage"), n.new("ShaderNodeMapping"), n.new("ShaderNodeUVMap")
        t.image = bpy.data.images.load(image)
        uv.uv_map = "UVMap"
        mp.inputs["Scale"].default_value = (1 / tile, 1 / tile, 1)
        l.new(uv.outputs["UV"], mp.inputs["Vector"])
        l.new(mp.outputs["Vector"], t.inputs["Vector"])
        l.new(t.outputs["Color"], p.inputs["Base Color"])
    return m

def box(name, a, b, mat, bevel=0.0012):
    """Quader zwischen zwei Ecken, Kanten gebrochen, UV in Metern (v entlang der langen Seite = Maserung)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    size = [b[i] - a[i] for i in range(3)]
    for v in bm.verts:
        v.co = [(a[i] + b[i]) / 2 + v.co[i] * size[i] for i in range(3)]
    if bevel:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=min(bevel, min(size) / 3), segments=2, affect="EDGES")
    long, uv = max(range(3), key=lambda i: size[i]), bm.loops.layers.uv.new("UVMap")
    for f in bm.faces:
        n = max(range(3), key=lambda i: abs(f.normal[i]))
        axes = sorted((i for i in range(3) if i != n), key=lambda i: i == long)
        for c in f.loops:
            c[uv].uv = (c.vert.co[axes[0]], c.vert.co[axes[1]])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o

def rod(name, a, b, r, mat):
    """Runder Stab zwischen zwei Punkten, z. B. Griff oder Kleiderstange."""
    from mathutils import Vector
    a, b = Vector(a), Vector(b)
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=(b - a).length, vertices=32, location=(a + b) / 2)
    o = bpy.context.object
    o.name, o.rotation_euler = name, (b - a).to_track_quat("Z", "Y").to_euler()
    o.data.materials.append(mat)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(40))
    return o

body = material("Korpus weiss matt", (0.72, 0.71, 0.69), 0.45)
metal = material("Griff Edelstahl", (0.60, 0.59, 0.57), 0.30, metallic=1.0)

# Rückseite bei y = 0, Vorderseite nach -y, Unterkante z = 0, mittig auf x = 0.
x, face = W / 2, -(D - HANDLE)         # face = Vorderkante der Türen
inner = face + FRONT + 0.002           # Vorderkante des Korpus
box("Seite links", (-x, inner, 0), (-x + T, 0, H), body)
box("Seite rechts", (x - T, inner, 0), (x, 0, H), body)
box("Deckel", (-x + T, inner, H - T), (x - T, 0, H), body)
box("Boden", (-x + T, inner, BASE), (x - T, 0, BASE + T), body)
box("Rueckwand", (-x + T, -0.008, BASE), (x - T, 0, H - T), body, 0)
box("Sockelblende", (-x + T, inner + 0.03, 0), (x - T, inner + 0.03 + T, BASE), body)
for side in (-1, 1):
    a, b = sorted((side * GAP / 2, side * (x - GAP / 2)))
    box(f"Tuer {side}", (a, face, BASE + GAP), (b, face + FRONT, H - GAP / 2), body)
    gx, y = side * 0.045, face - HANDLE + 0.006
    rod(f"Griff {side}", (gx, y, 0.95), (gx, y, 1.25), 0.006, metal)
    for z in (0.98, 1.22):
        rod(f"Griffstütze {side} {z}", (gx, y, z), (gx, face, z), 0.004, metal)

bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=True, export_apply=True, export_normals=True, export_materials="EXPORT", export_cameras=False, export_lights=False, export_animations=False)
`;

/** Ausführliche Anleitung für get_asset_guide. */
export function assetGuide(blender: string | null): string {
  return `# Fehlendes Möbel modellieren

Der Katalog enthält nur echte Möbel des Menschen, so nah an der Wirklichkeit wie möglich. Kein Platzhalter, kein ungefähres Modell.

## 1. Angaben sammeln
Frage nach allem, was fehlt, bevor du modellierst:
- Gesamtmaße: Breite, Tiefe (einschließlich Griffen), Höhe (einschließlich Füßen).
- Aufteilung: Zahl und Breite von Türen, Schubladen und Fächern, Sockel oder Füße, Fugen.
- Griffe: Form, Maße, genaue Lage.
- Material und Farbe jeder sichtbaren Fläche, Glanzgrad, Richtung der Maserung.
- Fotos: von vorne, schräg, Details von Griff, Kante und Oberfläche. Bei gekauften Möbeln Hersteller und Modell.

## 2. In Blender modellieren
${blender ? `Blender: ${blender}` : 'Blender wurde auf diesem Rechner nicht gefunden. Bitte den Menschen, es zu installieren (blender.org) oder BLENDER_PATH zu setzen.'}
Schreibe ein Python-Skript mit den Maßen als Variablen am Anfang. Es wird mit aufbewahrt; Varianten entstehen durch andere Werte, nie durch Strecken.
Fensterlos ausführen: "${blender ?? 'blender'}" --background --factory-startup --python-exit-code 1 --python moebel.py -- /absoluter/pfad/moebel.glb
Danach nachsehen, ob die GLB-Datei neu geschrieben wurde.
Stürzt Blender sofort beim Start ab, sperrt meist deine Sandbox die Grafikkarte. Dann den Befehl mit Zustimmung des Menschen außerhalb der Sandbox ausführen.

Lage und Maße (wird beim Import geprüft):
- 1 Einheit = 1 Meter, z nach oben.
- Rückseite bei y = 0, Vorderseite nach -y, mittig auf x = 0, Unterkante bei z = 0. Auch Hängeschränke beginnen bei z = 0; die Höhe über dem Boden setzt place_asset mit elevation.
- Gesamtmaße auf 1 cm genau.

Damit es echt aussieht:
- Bauteile einzeln mit echter Materialstärke (Platten meist 16 bis 22 mm), Fugen von 2 bis 4 mm zwischen Fronten.
- Alle Kanten brechen: 1 bis 2 mm Fase. Scharfe Kanten verraten jedes Computerbild.
- Nur Principled BSDF mit Base Color, Roughness, Metallic, Normal, Transmission. Prozedurale Knoten (Noise, Wave) gehen beim Export verloren; vorher in ein Bild backen.
- Holz, Stoff und Stein brauchen Bildtexturen in echter Größe, höchstens 4096 Pixel Kantenlänge. UV in Metern erleichtert das.
- Weiß ist nie heller als etwa 0.8. Metall bekommt ein eigenes Material mit Metallic 1, keine gemischten Metallic-Karten.
- Glas: Transmission 1, Roughness 0, als einzelne Fläche ohne Dicke.
- Sprechende Materialnamen, unter 500 000 Dreiecke, ohne Draco-Kompression, Texturen eingebettet.

## 3. Aufnehmen und prüfen
1. import_asset mit file, name, description, size (die gemessenen Maße, nicht die des Modells), source und sourceFile (das Skript).
2. Nennt der Fehler Mängel, das Skript korrigieren und wiederholen.
3. place_asset, dann render_view. Mit den Fotos vergleichen: Proportionen, Fugen, Griffe, Farbe, Glanz.
4. Verbesserungen als neue Version: import_asset mit derselben id und newVersion true, danach update_furniture mit der neuen version.

Eine Variante eines vorhandenen Modells: list_assets nennt unter files.source das Skript. Kopieren, Maße ändern, unter eigener id importieren.

## Beispielskript
\`\`\`python
${EXAMPLE}\`\`\`
`;
}

export { EXAMPLE as ASSET_EXAMPLE };

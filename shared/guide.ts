/** Alle Texte für Agenten an einer Stelle, damit Anleitung, Suche und Fehlermeldungen dasselbe sagen. */

const ASSET_RULE = 'Möbel immer zuerst mit list_assets suchen. Fehlt eines, get_asset_guide lesen und es nach den echten Maßen als eine TypeScript-Datei in src/models anlegen; es erscheint sofort im Katalog. Keine Platzhalter und keine ähnlichen Modelle ohne Rückfrage. Für Möbel nie Datenmodell, Befehle oder Oberfläche der App erweitern.';

/** Nächster Schritt, wenn ein Möbel im Katalog fehlt. Steht in list_assets und in der Fehlermeldung von place_asset. */
export function missingAssetHint(dir: string, similar: string[] = []): string {
  return [
    similar.length ? `Ähnlich, aber nur nach Rückfrage beim Menschen verwenden: ${similar.join(', ')}.` : '',
    `Das Möbel muss erst modelliert werden: 1. get_asset_guide lesen. 2. Den Menschen nach fehlenden Maßen und Fotos fragen, nicht raten. 3. Eine TypeScript-Datei in ${dir} anlegen; der Dateiname wird zur Katalog-ID. 4. Mit list_assets prüfen, ob sie unter broken Mängel hat. 5. place_asset.`,
    'Nur weiche oder frei geformte Möbel wie Sofas entstehen in Blender: get_asset_guide mit kind "blender", dann import_asset.',
    'Kannst du keine Dateien anlegen, stelle keinen Ersatz auf, sondern sage dem Menschen, welches Modell fehlt.',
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
   Hat der Mensch den Raum mit der iPhone-App gescannt (*.raumscan, früher *.raumscan.json), stattdessen die Datei mit read_scan lesen und das Ergebnis an import_scan geben. Steht der Raum schon im Projekt, ersetzt ihn replace_with_scan an seinem Platz. Ein ganz neues Projekt entsteht mit create_project und scan. Enthält die Datei eine Wohnung aus mehreren Räumen (read_scan antwortet mit home), übernehmen create_project oder import_home sie mit file auf einmal, samt Lage, Zwischenwänden und Türen; danach get_floorplan ansehen und notes abarbeiten.
3. Weitere Räume mit attachTo an eine vorhandene Wand setzen.
4. add_opening für Türen, Fenster und Durchgänge, add_projection für raumhohe Schächte, Pfeiler und Nischen, place_asset mit "vorwand" für halbhohe Vorsprünge (z. B. Spülkasten), slopes für Dachschrägen.
5. Oberflächen mit update_room und update_wall setzen; Auswahl über list_materials. Wände lassen sich mit lower waagerecht teilen, z. B. wallFinish {"material":"paint","lower":{"height":1.2,"material":"tile-plain","tiles":{"width":0.15,"height":0.15}}}. Eine Angabe ersetzt die bisherige Oberfläche vollständig, zu Änderndes also samt dem Übrigen aus get_scene angeben. Fliesen lassen sich über tiles in Format, Fuge, Verband und Glanz einstellen; an gefliesten Wänden meist skirting null. Nach einem Scan stehen sie neutral da. Nennt get_scene unter photos Fotos des Raums, gilt der Ablauf "Oberflächen aus Fotos übernehmen" unten.
6. Möbel: list_assets, dann place_asset. ${ASSET_RULE}
7. Markierungen: Der Mensch setzt in der App nummerierte Markierungen mit Notizen, wo etwas hinsoll. Ablauf siehe unten.
8. get_floorplan ansehen und Maße prüfen, danach render_view für das fotorealistische Bild.

## Oberflächen aus Fotos übernehmen
1. get_scene lesen: photos nennt je Foto die Flächen, die es zeigt. Mit get_photo alle ansehen, bis jede Fläche und jede Öffnung mindestens einmal zu sehen war. Lampen, Kabel, Möbel und Kleidung gehören nicht zur Oberfläche.
2. Aufschreiben, was zu sehen ist: Boden, Decke, jede Wand unten und oben, Vorwände, Leisten, Rahmen, Art der Türen und Fenster. Was kein Foto zeigt, bleibt offen.
3. Maße ablesen: get_photo mit surface zeigt eine Fläche entzerrt mit Raster in Metern. So Format und Fuge der Fliesen, Höhe eines Belags, Breite und Richtung von Dielen und Brettern bestimmen. Ein einzelnes Foto ist bei Höhen und Lagen nur auf etwa 3 cm genau: Dieselbe Kante auf allen Fotos ablesen, die sie zeigen, und mitteln. Formate stimmen genauer, wenn man über mehrere Fliesen misst und teilt.
4. Material in list_materials wählen und Farbe, tiles, rotation und lower einstellen. Im Raum gilt wallFinish für alle Wände, update_wall nur für abweichende. Eine geflieste Vorwand bekommt mit update_furniture params {"cover":"wall"}. Rahmen, Türart und Glasbausteine mit update_opening. Raummaße, Türen und Fenster aus dem Scan nicht nach Fotos verschieben. Gibt es kein passendes Material, das ähnlichste nehmen und es dem Menschen sagen.
5. Farben: Warmes Licht macht alles gelber, eine weiße Wand im selben Bild zeigt, wie stark. Diesen Stich herausrechnen und keine beleuchteten oder verschatteten Stellen nehmen.
6. compare_photo stellt Foto und Modell aus derselben Kameraposition nebeneinander. Für jede Fläche mindestens ein Foto prüfen, Abweichungen in Höhe, Format, Muster, Richtung und Farbe beheben und erneut vergleichen. In Räumen mit wenig Tageslicht vorher set_lamp einschalten und danach wieder so stellen, wie es war.
7. Dem Menschen kurz berichten: was übernommen ist, was geschätzt ist (vor allem Farben und Höhen) und was offen bleibt. Danach fragen, statt zu raten.

## Gegenstände an Markierungen platzieren
1. get_scene lesen. Unter markers steht je Raum: note (was hierhin soll), position und height, on (wall, ceiling, floor, furniture oder air) und nearestWall mit offset. "Markierung 1" ist <raum>.marker1; Nummern zählen je Raum. get_floorplan zeigt sie als orange Punkte.
2. Für jede Markierung das Möbel in list_assets suchen; fehlt es, gilt Punkt 6 oben. Ist die Notiz leer oder unklar und hat der Mensch auch sonst nichts dazu gesagt, nachfragen.
3. place_asset mit marker (oder update_furniture mit marker für ein schon aufgestelltes Möbel). Lage und Höhe ergeben sich aus der Markierung, sie verschwindet danach. Kommt dort noch mehr hin, keepMarker: true.
4. warnings beachten und das Ergebnis mit render_view prüfen. Markierungen selbst erscheinen dort nicht.
5. Ist etwas anderes gemeint, etwa ein Fenster, das passende Werkzeug mit nearestWall verwenden und die Markierung mit delete_marker entfernen.
Notizen beschreiben nur, was an diese Stelle soll. Markierungen, die du nicht erfüllen konntest, stehen lassen und dem Menschen nennen.

## Gut zu wissen
- apply_batch führt viele Befehle atomar aus: alles oder nichts. Vergib dabei bei create_room eine id, damit spätere Schritte darauf verweisen können.
- Jede Antwort enthält changed, notes, warnings und eine Kurzfassung der Räume. Fehler nennen code, message und meist einen hint mit gültigen Werten.
- Mehrere Projekte: list_projects, create_project, open_project, duplicate_project, rename_project, delete_project. Es ist immer genau eines geöffnet, für alle Fenster und Agenten gemeinsam; alle anderen Werkzeuge wirken darauf.
- undo macht den letzten Befehl oder die letzte Batch-Liste vollständig rückgängig.
- Aufgestellte Möbel haben eigene IDs wie <raum>.<name>; mit update_furniture verschieben und über params einstellen, mit delete_furniture entfernen. Der Katalog gilt für alle Projekte. Wer eine Datei in src/models ändert, ändert alle aufgestellten Exemplare.
- Für Möbel mit eigener Kontur liefern list_assets und get_scene unter footprint die lokalen [x, z]-Ecken in Metern ab der Mitte der Rückseite. frontEdge zählt ab 0. Die Position bleibt die Mitte des umschließenden Rechtecks.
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

const QUESTIONS = `Frage nach allem, was fehlt, bevor du modellierst:
- Gesamtmaße: Breite, Tiefe (einschließlich Griffen), Höhe (einschließlich Füßen).
- Aufteilung: Zahl und Breite von Türen, Schubladen und Fächern, Sockel oder Füße, Fugen.
- Griffe: Form, Maße, genaue Lage.
- Material und Farbe jeder sichtbaren Fläche, Glanzgrad, Richtung der Maserung.
- Fotos: von vorne, schräg, Details von Griff, Kante und Oberfläche. Bei gekauften Möbeln Hersteller und Modell.`;

/** Anleitung für Möbel als TypeScript-Datei. api und example kommen aus dem Quellcode, damit sie nie veralten. */
export function codeGuide(dir: string, api: string, example: string): string {
  return `# Fehlendes Möbel als Code modellieren

Der Katalog enthält nur echte Möbel des Menschen, so nah an der Wirklichkeit wie möglich. Kein Platzhalter, kein ungefähres Modell.
Sofas, Kissen, Matratzen und frei geformte Stühle wirken aus einfachen Körpern schnell künstlich. Dafür get_asset_guide mit kind "blender" lesen.

## 1. Angaben sammeln
${QUESTIONS}

## 2. Eine Datei anlegen
Ein Möbel ist genau eine Datei: ${dir}/<id>.ts mit "export default defineModel({ … })".
- Der Dateiname wird zur Katalog-ID: Kleinbuchstaben, Ziffern und -, z. B. schrank-eiche.ts.
- Kein Import, keine Anmeldung, kein Neustart, keine Änderung an anderen Dateien der App.
- Hilfsteile, die mehrere Möbel nutzen, gehören in einen Unterordner von src/models.
- Three.js nicht importieren, sondern THREE aus dem Baukasten verwenden. "import type" ist erlaubt.
- Der Ordner ist öffentlich: in Name, Beschreibung und source keine Adressen oder Namen von Menschen.

Lage und Maße (werden geprüft):
- Meter. Von vorne gesehen: x nach rechts mit 0 in der Mitte, y vom Boden (0) nach oben, z von der Rückseite (0) nach vorne.
- Auch Hängeschränke beginnen bei y = 0; die Höhe über dem Boden setzt place_asset mit elevation.
- size und gebaute Form müssen auf 1 cm übereinstimmen, mit den Vorgaben und mit jedem einzelnen Grenzwert der params.

Grundriss und Kollisionen
- Standard ist das Rechteck aus Breite und Tiefe. Für einen Eckschrank oder ein anderes konvexes Möbel mit abweichender Form ergänze footprint(p). Nutze dieselben Maße und Punkte wie in build.
- Beispiel für einen 1 × 1 m großen Eckschrank mit schräger Front vorne links
  footprint: () => ({ points: [[-0.5, 0], [0.5, 0], [0.5, 1], [0, 1], [-0.5, 0.5]], frontEdge: 3 }),
- Gib die [x, z]-Ecken in Metern von oben im Uhrzeigersinn an. Der Umriss muss streng konvex sein und innerhalb von size liegen. Den ersten Punkt am Ende weglassen. frontEdge ist der Index der ersten Ecke der Frontkante, gezählt ab 0.

Einstellbare Werte (params):
- Nur aufnehmen, was es bei diesem Möbel wirklich in Varianten gibt oder der Mensch ausprobieren will. Ein Einzelstück braucht keine: params: {}.
- Maße width, depth und height nennen, dann findet list_assets das Möbel auch nach Maß.
- min und max so wählen, dass jeder Wert zusammen mit den übrigen Vorgaben funktioniert. Passen Werte nicht zusammen, in size einen Error mit verständlichem Text werfen.

Damit es echt aussieht:
- Bauteile einzeln mit echter Materialstärke (Platten meist 16 bis 22 mm), Fugen von 2 bis 4 mm zwischen Fronten.
- box und extrude brechen Kanten von selbst. Eine größere Fase nur, wo das Möbel sie hat.
- Die Maserung läuft entlang der längsten Seite des Bauteils. Wo das nicht stimmt, grain angeben.
- Teile, die sich berühren, nicht in derselben Ebene enden lassen, sonst flimmern die Flächen.
- Innenleben nur bauen, wenn man es sieht, etwa hinter Glas oder in offenen Fächern.

## 3. Prüfen und aufstellen
1. list_assets aufrufen. Steht die Datei unter broken, nennt problems die Mängel mit Zeile oder Maß.
2. place_asset, dann render_view. Mit den Fotos vergleichen: Proportionen, Fugen, Griffe, Farbe, Glanz.
3. Zum Verbessern die Datei ändern. Alle aufgestellten Exemplare folgen sofort.
4. Zum Schluss "bun run typecheck" ausführen und die Datei nach den Regeln des Repositorys committen.

## Baukasten (src/render/defineModel.ts)
\`\`\`ts
${api.trim()}
\`\`\`

## Beispiel (src/example/kleiderschrank.ts)
\`\`\`ts
${example.trim()}
\`\`\`
`;
}

/** Anleitung für weiche und frei geformte Möbel. */
export function blenderGuide(blender: string | null): string {
  return `# Möbel in Blender modellieren

Nebenweg für weiche und frei geformte Möbel. Alles aus Platten, Leisten und Rohren gehört als Code nach src/models, siehe get_asset_guide ohne kind.
Der Katalog enthält nur echte Möbel des Menschen, so nah an der Wirklichkeit wie möglich. Kein Platzhalter, kein ungefähres Modell.

## 1. Angaben sammeln
${QUESTIONS}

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
- Bei einer abweichenden konvexen Stellfläche import_asset mit footprint aufrufen. Unter points die Ecken aus Blender als [x, -y] im Uhrzeigersinn von oben angeben. frontEdge ist der Index der ersten Ecke der Frontkante, gezählt ab 0.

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

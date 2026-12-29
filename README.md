# Raumplaner

Web-App zum Modellieren von Räumen: Wände, Türen, Fenster, Durchgänge, Dachschrägen, Vorsprünge, Oberflächen, Licht und eigene Möbel.
Die Darstellung ist per Path-Tracing gerechnet (Three.js, WebGPU). Alles, was die Oberfläche kann, kann auch ein AI-Agent über MCP oder REST.

## Starten

Voraussetzungen: [Bun](https://bun.com) ab 1.5 und ein Browser mit WebGPU (Chrome, Edge oder Safari 26).

```bash
bun install
```

Einmalig die Oberflächentexturen erzeugen (dauert etwa eine halbe Minute, sie liegen nicht im Repository):

```bash
bun run textures
```

```bash
bun run dev
```

Danach <http://localhost:4400> öffnen. Geänderter Code wird im laufenden Betrieb ausgetauscht: Der Server startet nicht neu, Projektstand, Verlauf und offene Fenster bleiben erhalten. Nur nach Änderungen an Abhängigkeiten ist ein Neustart nötig. Für den Betrieb ohne Entwicklungsmodus erst `bun run build`, dann `bun start`.

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `PORT` | `4400` | Port des Servers |
| `DATA_DIR` | `data` | Ordner der gespeicherten Projekte (JSON) und importierter GLB-Modelle (`assets`) und Fotos aus Raumscans (`fotos`), Gelöschtes liegt darin unter `geloescht` |
| `BLENDER_PATH` | automatisch gesucht | Pfad zu Blender, den Agenten für weiche und frei geformte Möbel genannt bekommen |

Der Server nimmt nur Verbindungen vom eigenen Rechner an.

## Agenten anbinden

Claude Code:

```bash
claude mcp add --transport http roomplanner http://localhost:4400/mcp
```

Codex:

```bash
codex mcp add roomplanner --url http://localhost:4400/mcp
```

Antigravity:

```bash
agy mcp add --type http roomplanner http://localhost:4400/mcp
```

| Zugang | Adresse |
| --- | --- |
| MCP (Streamable HTTP) | `/mcp` |
| REST, ein Aufruf je Werkzeug | `POST /api/tools/<name>` |
| OpenAPI-Beschreibung | `/api/openapi.json` |
| Anleitung für Agenten | `/llms.txt` |

Wichtige Werkzeuge: `get_scene` liest den Stand, `create_room`, `add_opening` und `add_projection` modellieren, `apply_batch` führt viele Schritte auf einmal aus (alles oder nichts), `get_floorplan` liefert den bemaßten Grundriss, `render_view` das fotorealistische Bild. `render_view` braucht ein geöffnetes Browserfenster der App, weil dort die Grafikkarte rechnet.

## Markierungen

Mit **Markierung setzen** (Taste `M`) zeigst du einem Agenten, wo etwas hinsoll: im Grundriss oder in der 3D-Ansicht auf Boden, Wand, Decke oder ein Möbel klicken und eine Notiz dazuschreiben, z. B. „Stehlampe mit schwarzem Schirm“. Danach genügt ein Satz wie „Platziere die Gegenstände an den Markierungen“.

Markierungen sind je Raum nummeriert, lassen sich im Grundriss ziehen und erscheinen auf keinem Foto. Agenten finden sie in `get_scene` unter `markers` und stellen mit `place_asset` und `marker` genau dort auf: an der Wand mittig auf der Markierung, an der Decke darunter, sonst darauf. Eine erledigte Markierung verschwindet, `undo` holt sie zurück. Verwaltet werden sie mit `add_marker`, `update_marker` und `delete_marker`.

## Maße in der 3D-Ansicht

In der Raumansicht zeigt die Fläche unter dem Punkt in der Bildmitte ihre Maße: Wand (Länge, Höhe), Boden und Decke (Länge, Breite, Raumhöhe), Tür und Fenster (Breite, Höhe, Abstände, Brüstung). Unter Dachschrägen gilt die Höhe an genau dieser Stelle.

1. Fläche anschauen und klicken. Die Maus wird frei, das erste Maß steht zum Überschreiben bereit.
2. Wert eintippen, mit Tab zum nächsten Maß.
3. Die Eingabetaste übernimmt und kehrt zum Umsehen zurück, Esc verwirft.

Der Pfeil einer Maßlinie zeigt auf das Ende, das sich bewegt. Bei Längen quer durch den Raum ist das die Wand, die der angeschauten Stelle näher liegt. Liegt auf der angeschauten Höhe eine Tür oder ein Fenster in der Wand, reicht das waagerechte Maß nur bis zu dessen Kante und verschiebt die Öffnung; darüber und darunter gilt die ganze Wandlänge. In der Modellansicht genügt ein Klick auf die Fläche.

**Bemaßung (B)** schaltet die Maße ein und aus, auch mit der Taste `B` beim Umsehen. Ausgeschaltet wählt ein Klick die Fläche nur aus, die Maus bleibt eingefangen.

## Nackter Raum

**Nackter Raum (N)** blendet alle Möbel aus und wieder ein, auch mit der Taste `N` beim Umsehen: in der 3D-Ansicht, im Grundriss und auf Fotos, samt ihrem Schatten. Gelöscht wird dabei nichts. Türen, Fenster, Vorwände, Deckenlampe und Markierungen bleiben sichtbar. Wer ein Möbel in der Liste wählt oder neu aufstellt, blendet alle wieder ein. Agenten rendern mit `render_view` und `furniture: false` ohne Möbel, unabhängig vom Schalter in der App.

## Oberflächen

Boden, Wände und Decke haben je ein Material, einzelne Wände auf Wunsch ein eigenes. Farben sind meist frei wählbar.

- **Geteilte Wand:** Unter **Aufteilung** „unten anders“ wählen und die Höhe eintragen, z. B. Fliesen bis 1,20 m und darüber Farbe. Das geht für alle Wände des Raums oder nur für eine. Fliesen und Profilholz stehen dabei 9 mm vor der Wand, an den Raummaßen ändert das nichts. Auf Wunsch sitzt eine Abschlussleiste darauf. Eine Vorwand bekommt mit **Oberfläche** „wie die Wand“ denselben Belag.
- **Fliesen:** Breite, Höhe, Verband, Fugenbreite, Fugenfarbe, Glanz und Verlegerichtung sind einstellbar. Das Muster beginnt an der Wand unten links mit einer ganzen Fliese, auf dem Boden am Nullpunkt des Grundrisses.

Agenten finden die Auswahl in `list_materials` und setzen sie mit `update_room` und `update_wall`: `lower` teilt eine Wand, `tiles` stellt Fliesen ein.

### Aus den Fotos eines Scans

Nach einem Scan steht der Raum neutral da. Bitte dann einen verbundenen Agenten, die Oberflächen aus den Fotos zu übernehmen. Der Ablauf dafür steht in seiner Anleitung (`get_guide`):

- `get_photo` zeigt ein Foto, mit `surface` entzerrt auf eine Wand, den Boden oder die Decke samt Raster in Metern. Daran liest er Fliesenformat und Höhen ab. Ein einzelnes Foto ist dabei auf etwa 3 cm genau, deshalb mittelt er mehrere.
- `compare_photo` stellt das Foto neben das Modell aus derselben Kameraposition. Dafür muss der Raumplaner im Browser geöffnet sein.

Farben bleiben eine Schätzung, weil das Licht im Raum sie verfälscht.

## Räume mit dem iPhone scannen

Die App [Raumscan](ios/README.md) erfasst einen Raum oder eine ganze Wohnung mit dem LiDAR eines iPhone Pro, macht dabei Fotos der Oberflächen, rechnet nachgemessene Lasermaße ein und gibt alles in einer Datei `*.raumscan` aus. Ältere Dateien `*.raumscan.json` funktionieren weiterhin.

- **Neues Projekt aus Scan …** im Projektmenü legt ein Projekt mit den gescannten Räumen an.
- **Scan importieren** in der Raumliste ergänzt sie mit Türen und Fenstern im geöffneten Projekt.

Agenten lesen die Datei mit `read_scan` und geben das Ergebnis an `create_project` oder `import_scan`. Eine Wohnung übernehmen `create_project` oder `import_home` direkt aus der Datei.

### Mehrere Räume

Werden mehrere Räume in einem Durchgang gescannt, enthält die Datei auch ihre Lage zueinander. Der Raumplaner setzt sie so zusammen:

- Alle Räume stehen gerade zueinander. Schräg bleibt nur, wer um mehr als 4° abweicht.
- Zwischenwände bekommen die gescannte Dicke, geschätzt auf etwa 3 cm genau und mindestens 6 cm. Liegen zwei Räume näher beieinander, rücken sie auseinander, und ein Hinweis nennt sie.
- Eine Tür zwischen zwei Räumen entsteht nur einmal, auch wenn sie in beiden Räumen gescannt ist.
- Räume auf verschiedenen Etagen stehen getrennt nebeneinander, ebenso Räume, die sich im Scan überschneiden.

Räume aus einzelnen Scans kennen ihre Lage nicht. Sie stehen nach dem Import rechts neben den vorhandenen, ein Agent schiebt sie mit `update_room` an ihren Platz. Umgekehrt lässt sich mit **Durch Scan ersetzen** auch ein einzelner Raum aus einer Wohnungsdatei auswählen.

Steht der Raum schon im Projekt, wähle ihn aus und klicke auf **Durch Scan ersetzen**. Der Scan dreht sich selbst passend, die Vorschau zeigt den bisherigen Umriss gestrichelt und alle Maße im Vergleich. Liegt er falsch herum, hilft **Um 90° drehen**. Wände zu Nachbarräumen bleiben liegen, Abweichungen gehen zu den übrigen Seiten. Oberflächen, Möbel, Markierungen und Türen der Nachbarräume bleiben erhalten, ebenso Öffnungen, die der Scan nicht erkannt hat. **Rückgängig** nimmt alles in einem Schritt zurück. Agenten nutzen `replace_with_scan`.

Materialien und Farben erkennt der Import nicht, ein neuer Raum steht zunächst neutral da. Die Fotos erscheinen in der Seitenleiste bei Boden, Decke, Wand, Tür oder Fenster und helfen beim Auswählen, Agenten sehen sie mit `get_photo` an. Sie liegen nur auf diesem Rechner unter `data/fotos/` und bleiben dort auch, wenn ein Raum oder Projekt gelöscht wird.

Halbhohe Vorsprünge wie eine Vorwand mit Spülkasten findet die App in der Punktwolke des LiDAR. Im Raumplaner stehen sie als Möbel **Vorwand** mit einstellbarer Breite, Tiefe, Höhe und Farbe. Wird derselbe Raum später noch einmal ersetzt, bekommt die vorhandene Vorwand die neuen Maße.

Die Dicke einer Zwischenwand misst der Scan eines einzelnen Raums nicht, sie bleibt wie im Projekt.

## Möbelkatalog

Der Katalog enthält Modelle echter Möbel und gilt für alle Projekte. Der Normalfall: Ein Möbel ist eine TypeScript-Datei in `src/models/`, z. B. `schrank-eiche.ts`, gebaut aus Quadern, Rahmen, Zylindern und eigener Geometrie. Aufbau: `src/render/defineModel.ts`, Beispiel: `src/example/kleiderschrank.ts`.

1. Der Agent sucht mit `list_assets`. Fehlt das Möbel, nennt die Antwort die nächsten Schritte.
2. `get_asset_guide` erklärt Baukasten, Lage und Maße.
3. Der Agent legt die Datei an. Sie erscheint sofort im Katalog, ohne Import, Neustart oder Build. Stimmen Maße oder Lage nicht, nennt `list_assets` die Mängel unter `broken`.
4. `place_asset` stellt das Möbel an eine Wand oder frei in den Raum und meldet Zusammenstöße mit Wänden, Türen, Dachschrägen und anderen Möbeln.

Modelle können mit `footprint(p)` eine eigene konvexe Stellfläche und eine Frontkante angeben. Der [Eckschrank](src/models/rauch-eckschrank-sonoma.ts) verwendet dafür dieselben fünf Ecken wie für seine Deckplatte. Grundriss, Markierungen und Kollisionsprüfung verwenden diese Kontur. Ohne Angabe gilt das Rechteck aus Breite und Tiefe.

Einstellbare Werte wie Breite, Türenzahl oder Farbe (`params`) gelten je aufgestelltem Möbel und lassen sich auch in der Seitenleiste ändern. Wer die Datei ändert, ändert alle aufgestellten Exemplare; frühere Fassungen bewahrt Git. Der Ordner ist Teil des öffentlichen Repositorys, Grundrisse in `data/` sind es nicht.

Für Sofas, Kissen und fertige Herstellermodelle gibt es den Weg über GLB-Dateien, etwa aus Blender: `get_asset_guide` mit `kind: "blender"`, dann `import_asset`. Diese Modelle liegen unter `data/assets/` und haben unveränderliche Versionsnummern; aufgestellte Möbel behalten ihre, bis `update_furniture` sie wechselt.

## Konventionen

- Längen in Metern, Winkel in Grad. x zeigt nach Osten, y nach Norden, z nach oben.
- Raummaße sind lichte Innenmaße, Wanddicken kommen außen dazu.
- Möbel: Vorderseite zeigt bei Drehung 0 nach −y, gedreht wird gegen den Uhrzeigersinn.
- Wände heißen `<raum>.w1`, `.w2` … im Uhrzeigersinn. Links und rechts gelten von innen gesehen.
- Für Glasbausteine am Fenster unter **Ausführung → Bauart** „Glasbausteine“ wählen oder bei `add_opening` bzw. `update_opening` den Wert `style: "glass-block"` setzen. Das Raster passt sich in Schritten von etwa 25 cm an Breite und Höhe an. `frameColor` bestimmt die Fugenfarbe. Mit `style: "flush"` wechselt das Fenster zurück zu Flügeln.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `shared/` | Datenmodell, Geometrie, Befehle mit Prüfung, Möbel, Grundriss, Kamera, Texte für Agenten |
| `server/` | HTTP, MCP, Speicherung, Möbelkatalog mit Prüfung der Modelle, Render-Aufträge |
| `src/render/` | Szene, Himmel und Sonne, Echtzeitansicht, Path-Tracing |
| `src/models/` | Möbel, eine Datei je Möbel |
| `src/ui/` | Oberfläche |
| `ios/` | iPhone-App Raumscan |
| `scripts/textures.ts` | erzeugt die Oberflächentexturen (`bun run textures`) |

Ein neuer Befehl in `shared/commands.ts` steht automatisch in MCP, REST, OpenAPI und `apply_batch` bereit.

```bash
bun run typecheck
```

```bash
bun test
```

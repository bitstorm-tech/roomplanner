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
| `DATA_DIR` | `data` | Ordner der gespeicherten Projekte (JSON) und des Möbelkatalogs (`assets`), Gelöschtes liegt darin unter `geloescht` |
| `BLENDER_PATH` | automatisch gesucht | Pfad zu Blender, den Agenten für neue Möbelmodelle genannt bekommen |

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

## Möbelkatalog

Der Katalog enthält Modelle echter Möbel und gilt für alle Projekte. Er liegt unter `data/assets/` und damit nicht im Repository.

1. Der Agent sucht mit `list_assets`. Fehlt das Möbel, nennt die Antwort die nächsten Schritte.
2. `get_asset_guide` erklärt das Modellieren in Blender, mit Beispielskript.
3. `import_asset` prüft die GLB-Datei (Maße, Nullpunkt, Materialien, Texturen) und nimmt sie auf. Das Blender-Skript wird für Varianten mit aufbewahrt.
4. `place_asset` stellt das Möbel an eine Wand oder frei in den Raum und meldet Zusammenstöße mit Wänden, Türen, Dachschrägen und anderen Möbeln.

Versionen sind unveränderlich: Eine Überarbeitung bekommt eine neue Nummer, aufgestellte Möbel behalten ihre, bis `update_furniture` sie wechselt. Blender braucht nur, wer neue Modelle erstellt.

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
| `server/` | HTTP, MCP, Speicherung, Möbelkatalog mit Import-Prüfung, Render-Aufträge |
| `src/render/` | Szene, Himmel und Sonne, Echtzeitansicht, Path-Tracing |
| `src/ui/` | Oberfläche |
| `scripts/textures.ts` | erzeugt die Oberflächentexturen (`bun run textures`) |

Ein neuer Befehl in `shared/commands.ts` steht automatisch in MCP, REST, OpenAPI und `apply_batch` bereit.

```bash
bun run typecheck
```

```bash
bun test
```

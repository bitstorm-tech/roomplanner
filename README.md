# Raumplaner

Web-App zum Modellieren von Räumen: Wände, Türen, Fenster, Durchgänge, Dachschrägen, Vorsprünge, Oberflächen und Licht.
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
| `DATA_DIR` | `data` | Ordner der gespeicherten Projekte (JSON), gelöschte liegen darin unter `geloescht` |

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

## Konventionen

- Längen in Metern, Winkel in Grad. x zeigt nach Osten, y nach Norden, z nach oben.
- Raummaße sind lichte Innenmaße, Wanddicken kommen außen dazu.
- Wände heißen `<raum>.w1`, `.w2` … im Uhrzeigersinn. Links und rechts gelten von innen gesehen.

## Aufbau

| Ordner | Inhalt |
| --- | --- |
| `shared/` | Datenmodell, Geometrie, Befehle mit Prüfung, Grundriss, Kamera |
| `server/` | HTTP, MCP, Speicherung, Render-Aufträge |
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

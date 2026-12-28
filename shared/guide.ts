/** Kurzanleitung für Agenten: MCP-Instructions, /llms.txt und get_guide. */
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
6. get_floorplan ansehen und Maße prüfen, danach render_view für das fotorealistische Bild.

## Gut zu wissen
- apply_batch führt viele Befehle atomar aus: alles oder nichts. Vergib dabei bei create_room eine id, damit spätere Schritte darauf verweisen können.
- Jede Antwort enthält changed, notes, warnings und eine Kurzfassung der Räume. Fehler nennen code, message und meist einen hint mit gültigen Werten.
- Mehrere Projekte: list_projects, create_project, open_project, duplicate_project, rename_project, delete_project. Es ist immer genau eines geöffnet, für alle Fenster und Agenten gemeinsam; alle anderen Werkzeuge wirken darauf.
- undo macht den letzten Befehl oder die letzte Batch-Liste vollständig rückgängig.
- render_view braucht ein geöffnetes Browserfenster der App. get_floorplan funktioniert immer.
- Fehlen dir Maße, frage den Menschen, statt zu raten: Wandlängen, Raumhöhe, Lage und Größe von Türen und Fenstern, Brüstungshöhe, Himmelsrichtung.
`;

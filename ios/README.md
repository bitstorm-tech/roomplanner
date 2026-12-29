# Raumscan

iPhone-App, die einen Raum oder eine ganze Wohnung mit dem LiDAR scannt, Fotos der Oberflächen macht, die Lasermaße dazunimmt und alles in einer Datei an den Raumplaner gibt.

Der Scan liefert die Form des Raums und die Lage von Türen und Fenstern. Er allein ist auf ein bis einige Zentimeter genau. Verlässliche Maße auf 1 cm kommen deshalb von einem Laser-Entfernungsmesser.

## Installieren

Voraussetzungen: iPhone Pro ab Modell 12 oder iPad Pro ab 2020, iOS 17 oder neuer, ein Mac mit Xcode.

1. In Xcode unter **Settings → Accounts** mit der Apple-ID anmelden. Eine kostenlose genügt.
2. Das iPhone per Kabel anschließen und dem Mac vertrauen. Auf dem iPhone unter **Einstellungen → Datenschutz & Sicherheit** den Entwicklermodus einschalten.
3. `ios/Lokal.xcconfig` mit der eigenen Team-Kennung anlegen: `DEVELOPMENT_TEAM = ABCDE12345`. Die Datei bleibt außerhalb des Repositorys. Ist die Bundle-ID schon vergeben, dort auch `PRODUCT_BUNDLE_IDENTIFIER` ändern.
4. `ios/Raumscan.xcodeproj` öffnen, oben das iPhone wählen und starten.
5. Beim ersten Start auf dem iPhone unter **Einstellungen → Allgemein → VPN und Geräteverwaltung** dem eigenen Zertifikat vertrauen.

Mit einer kostenlosen Apple-ID läuft die App sieben Tage, danach erneut aus Xcode starten. Die gespeicherten Räume bleiben dabei erhalten.

## Benutzen

1. **Räume scannen**: langsam einmal an allen Wänden entlanggehen, jede Ecke bis zum Boden und zur Decke erfassen. Licht an, Türen zu, Spiegel möglichst abhängen.
2. Die blaue Wand mit dem Laser nachmessen und den Wert eintragen, **Weiter** springt zur nächsten. Grüne Wände sind auf 1 cm bestimmt, orange noch nicht. In einem rechteckigen Raum reichen zwei Wände.
3. Zur Kontrolle die gestrichelte Diagonale messen. Sie zeigt, ob die Ecken wirklich rechtwinklig sind.
4. Raumhöhe sowie Lage und Größe von Türen und Fenstern nachmessen, soweit sie wichtig sind.
5. Oben auf **Teilen** tippen, per AirDrop an den Mac schicken und dort im Raumplaner auf **Scan importieren** klicken, für ein neues Projekt im Projektmenü auf **Neues Projekt aus Scan …**. Gibt es den Raum dort schon, stattdessen den Raum auswählen und **Durch Scan ersetzen** klicken.

Eine schräge Decke meldet die App als Hinweis, im Raumplaner wird sie von Hand ergänzt. Gebogene Wände werden gerade.

### Mehrere Räume

1. Nach dem ersten Raum einen Namen eintragen und auf **Nächster Raum** tippen. Der fertige Raum ist damit gespeichert.
2. Mit dem iPhone in der Hand durch die offene Tür in den nächsten Raum gehen und dort weiterscannen. Die Kamera dabei nicht verdecken und die App nicht verlassen, sonst verliert das iPhone seine Lage.
3. Beim Scannen auch einmal durch die offene Tür in den vorigen Raum schwenken. Daran richtet die App beide Räume aufeinander aus.
4. Nach dem letzten Raum auf **Fertig** tippen. Die Räume stehen nun als Wohnung mit gemeinsamem Grundriss in der Liste, **Teilen** schickt alle zusammen in einer Datei.

Lasermaße gehören weiterhin in jeden einzelnen Raum. Hat das iPhone zwischendurch seine Lage verloren, sagt die App das. Der Raum danach steht dann für sich oder beginnt eine neue Wohnung. Zu einer fertigen Wohnung lassen sich später keine Räume hinzufügen. Beim Löschen einer Wohnung verschwinden alle ihre Räume.

### Raum löschen

Im geöffneten Raum oben auf den Papierkorb tippen oder in der Raumliste nach links wischen und **Löschen** wählen. Erst nach Bestätigung mit **Raum löschen** entfernt die App den Scan samt Lasermaßen, Fotos und Punktwolke vom Gerät. Bereits in den Raumplaner importierte Räume bleiben erhalten.

### Fotos

Beim Scannen macht die App von selbst Fotos und behält davon höchstens 24, die Boden, Decke, Wände, Türen und Fenster möglichst vollständig, scharf und gerade zeigen. Zu jedem speichert sie, wo die Kamera stand. Für gute Bilder Licht anmachen, das iPhone ruhig bewegen und auch Boden und Decke erfassen.

Unter **Oberflächen → Fotos** stehen sie nach Flächen sortiert. Ist von einer Fläche zu wenig zu sehen, sagt die App das. Dort lassen sich Fotos löschen und weitere aufnehmen oder aus der Mediathek hinzufügen. Aufnahmeort und Uhrzeit entfernt die App aus solchen Bildern.

Die Fotos bleiben auf dem iPhone, bis du den Raum teilst, und gehören zum iCloud-Backup des Geräts, falls es eingeschaltet ist.

### Punktwolke

RoomPlan kennt nur Wände, Türen, Fenster und einige Möbel. Halbhohe Vorsprünge wie eine Vorwand am WC fehlen ihm. Die App zeichnet deshalb beim Scan auch die Messpunkte des LiDAR auf und sucht darin selbst danach. Gefundene Vorsprünge erscheinen im Grundriss, lassen sich nachmessen und gehen mit an den Raumplaner. Auch ein Schrank an der Wand kann als Vorsprung gelten, dann den Schalter **In den Raumplaner übernehmen** ausstellen. Damit Vorsprünge gut erfasst sind, langsam aus 1 bis 2 m Abstand von vorn, von oben und von den Seiten darüberschwenken.

Aus den Messpunkten bestimmt die App auch die Wände und die Raumhöhe neu, RoomPlan gibt nur noch die ungefähre Lage vor. Zwei Dinge meldet sie unter **Bitte prüfen**:

- **Doppelt erfasste Wände**: Dieselbe Wand liegt im Scan an zwei Stellen, weil sich das iPhone unterwegs mit seiner Lage verschätzt hat. Sie ist im Grundriss gestrichelt. Der Hinweis nennt die Wand, die der Laser nachmessen sollte.
- **Absatz in den Wänden**, etwa über einer Fliesenkante: Die Maße gelten darunter, auch der Laser muss dort messen.

Beim Scannen speichert die App kurze Abschnitte von höchstens einigen Sekunden und schiebt sie danach so übereinander, dass gemeinsam gesehene Flächen aufeinanderliegen. Das hilft am meisten, wenn man Wände mehrmals und zum Schluss noch einmal den Anfang erfasst. Aufnahmen aus früheren Versionen der App lassen sich nicht mehr ausrichten, ihre Wände wertet die App trotzdem aus.

Die Punkte sind auf ein Raster von 1 cm zusammengefasst, ein kleiner Raum belegt wenige Megabyte. Ab 3 Millionen Punkten wird das Raster gröber, die Datei bleibt so unter 50 MB. Das iCloud-Backup enthält die Punktwolke nicht. Unten auf der Seite des Raums stehen Größe und **Punktwolke löschen**.

**Daten zur Fehlersuche teilen** an derselben Stelle gibt zwei Dateien auf einmal aus: die Rohdaten von RoomPlan (`.rohdaten.json`) und die Punktwolke (`.ply`). Der Raumplaner braucht sie nicht. Die Punktwolke öffnen auch Blender, MeshLab und CloudCompare.

## Rechnung

`Kern/` enthält alles, was ohne iPhone auskommt:

- `ScannedPlan` verbindet die einzelnen Wände aus RoomPlan zu einem Umriss und ordnet ihm die Öffnungen zu.
- `AdjustedPlan` gleicht Scan und Laser nach der Methode der kleinsten Quadrate aus. Lasermaße zählen mit ±2 mm, der Scan je nach Wand mit einem bis einigen Zentimetern. Rechte Winkel gelten als exakt, solange die Lasermaße dazu passen. Aus derselben Rechnung stammt die Unsicherheit jeder Wand. Die angenommene Genauigkeit des Scans ist geschätzt und steht in `Sigma`.
- `PointCloud` fasst die Tiefenbilder zur Punktwolke zusammen. Ihre Koordinaten sind die der Rohdaten, z ist die Höhe.
- `SegmentedCloud` hält die Abschnitte des Scans getrennt. `Alignment` dreht und verschiebt sie so, dass Flächenstücke von 10 cm aufeinanderliegen, und hält dabei die Bahn der Kamera zusammen.
- `Survey` legt durch die Messpunkte jeder Wand eine Gerade, bestimmt daraus Ecken und Raumhöhe und schätzt je Wand die Unsicherheit. Wo Punkte fehlen, gilt RoomPlan.
- `Projection` sucht Vorsprünge: waagerechte Flächen, die an eine Wand anschließen und unter deren Vorderkante eine senkrechte Fläche steht. Der Scan verschiebt sich unterwegs um 1 bis 3 cm gegen sich selbst, deshalb zählt der Abstand zu Wand und Boden direkt daneben.
- `PhotoPool` entscheidet während des Scans, welche Kamerabilder sich lohnen. `SurfaceGrid` prüft danach, welche Teile jeder Fläche ein Bild zeigt, wählt die besten aus und meldet Lücken.
- `Home` legt mehrere Räume einer Aufnahme aneinander: `Alignment` vergleicht dafür ganze Räume statt Abschnitte, gemeinsam gesehen sind Boden, Decke und Wände durch offene Türen. `TrackingWatch` merkt, wenn das iPhone zwischendurch seine Lage verliert.
- `DriftCorrection` rückt die Kameras der Fotos genauso zurecht wie die Messpunkte aus demselben Augenblick.
- `ScanFile` enthält die Maße für die Befehle `import_scan`, `replace_with_scan` und `create_project`. `ScanPackage` packt sie mit den Fotos (`fotos/`) und deren Kamerapositionen (`fotos.json`) in eine Datei `*.raumscan`, technisch ein ZIP. `HomeFile` ergänzt für `import_home` die Lage der Räume.

```bash
swift test --package-path ios/Kern
```

Einen eigenen Scan (`<Name>.rohdaten.json` und `<Name>.ply` in einem Ordner) am Mac auswerten:

```bash
SCAN="$HOME/Downloads/Raum 1" swift test --package-path ios/Kern --filter testOwnScan
```

Ausrichtung und Unsicherheit sind an simulierten Räumen geprüft, in denen sich das iPhone verschätzt, noch nicht an echten Lasermaßen. Der Vergleich über 40 Räume:

```bash
VERGLEICH=40 swift test --package-path ios/Kern -c release -Xswiftc -enable-testing --filter testManyRooms
```

Die Tests vergleichen auch `tests/beispiel.raumscan.json`, mit der `bun test` den Import prüft. `tests/beispiel.raumscan` enthält denselben Raum mit zwei kleinen Testbildern, `tests/wohnung.raumscan` eine Wohnung mit drei Räumen. Nach einer gewollten Änderung an Format oder Rechnung neu schreiben:

```bash
BEISPIEL_SCHREIBEN=1 swift test --package-path ios/Kern
```

import SwiftUI

/// Eine Wohnung: gemeinsamer Grundriss, ihre Räume und die Datei für den Raumplaner.
struct HomeDetail: View {
    @Environment(RoomStore.self) private var store
    let home: Home
    let onDelete: (Home) -> Void
    @State private var name = ""
    @State private var evaluating = false

    var body: some View {
        let rooms = store.rooms(of: home), file = try? HomeFile(home, rooms)
        List {
            Section {
                HomePlan(outlines: file?.outlines ?? [], rooms: file?.rooms.map(\.scan) ?? []).frame(height: 300).listRowInsets(.init())
            } footer: {
                Text("So liegen die Räume zueinander. Der Raumplaner stellt sie gerade und fasst Türen zusammen, die von beiden Seiten gescannt sind.")
            }
            if evaluating { ProgressView("Die Punktwolken werden ausgewertet").frame(maxWidth: .infinity) }
            Section {
                ForEach(rooms) { record in NavigationLink(value: Route.room(record.id)) { RoomRow(record: record) } }
            } header: { Text("Räume") } footer: { Text("Öffne einen Raum, um Lasermaße einzutragen, Fotos zu prüfen oder ihn umzubenennen.") }
            Section("Wohnung") { TextField("Name", text: $name).onSubmit(rename).submitLabel(.done) }
        }
        .navigationTitle(home.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button("Wohnung löschen", systemImage: "trash", role: .destructive) { onDelete(home) }
                // Erst nach der Auswertung stehen Wände und Vorsprünge genau fest.
                shareLink(rooms).disabled(evaluating)
            }
        }
        .onAppear { name = home.name }
        .onDisappear(perform: rename)
        .task { await evaluate() }
    }

    private func rename() {
        let new = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !new.isEmpty, new != home.name, var stored = store.homes.first(where: { $0.id == home.id }) else { return }
        stored.name = new
        store.save(stored)
    }

    private func shareLink(_ rooms: [ScanRecord]) -> some View {
        let home = home, store = store
        let file = SharedFile(name: "\(ScanFile.fileName(home.name)).\(ScanPackage.fileExtension)", content: .package {
            try ScanPackage.write(home, rooms, to: $0) { photo, record in try Data(contentsOf: store.file(of: photo, in: record)) }
        })
        return ShareLink("An den Raumplaner", item: file, preview: SharePreview(home.name))
    }

    private func evaluate() async {
        // Nacheinander, denn jede Punktwolke belegt viel Arbeitsspeicher.
        for id in home.places.map(\.room) {
            guard let record = store.records.first(where: { $0.id == id }), let evaluation = store.evaluation(of: record) else { continue }
            evaluating = true
            let found = await evaluation()
            // Der Raum kann inzwischen geändert oder gelöscht sein.
            guard var current = store.records.first(where: { $0.id == id }) else { continue }
            if current.projections == nil { current.projections = found.projections }
            if current.survey == nil { current.survey = found.survey }
            store.update(current)
        }
        evaluating = false
    }
}

/// Grundriss aller Räume mit ihren Namen.
private struct HomePlan: View {
    let outlines: [[Vec]], rooms: [ScanFile]

    var body: some View {
        Canvas { g, size in
            let all = outlines.flatMap { $0 }
            guard let left = all.map(\.x).min(), let right = all.map(\.x).max(), let bottom = all.map(\.y).min(), let top = all.map(\.y).max() else { return }
            let margin = 20.0, k = min((size.width - 2 * margin) / (right - left), (size.height - 2 * margin) / (top - bottom)), middle = Vec((left + right) / 2, (bottom + top) / 2)
            func at(_ p: Vec) -> CGPoint { CGPoint(x: size.width / 2 + (p.x - middle.x) * k, y: size.height / 2 - (p.y - middle.y) * k) }
            for (corners, room) in zip(outlines, rooms) {
                let shape = Path { $0.addLines(corners.map(at)); $0.closeSubpath() }
                g.fill(shape, with: .color(.accentColor.opacity(0.1)))
                g.stroke(shape, with: .color(.primary.opacity(0.7)), style: .init(lineWidth: 2.5, lineJoin: .round))
                for o in room.openings {
                    let a = corners[o.wall - 1], u = (corners.at(o.wall) - a).unit, line = Path { $0.move(to: at(a + u * o.offset)); $0.addLine(to: at(a + u * (o.offset + o.width))) }
                    g.stroke(line, with: .color(Color(.secondarySystemGroupedBackground)), lineWidth: 5)
                    if o.type != "passage" { g.stroke(line, with: .color(o.type == "window" ? .cyan : .brown), lineWidth: 2.5) }
                }
                let spot = corners.contains(corners.middle) ? corners.middle : corners[0]
                g.draw(Text(room.name).font(.footnote.weight(.medium)), at: at(spot))
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Grundriss mit \(rooms.map(\.name).formatted())")
    }
}

private extension Array where Element == Vec {
    /// Mitte des umschließenden Rechtecks.
    var middle: Vec { Vec((map(\.x).min()! + map(\.x).max()!) / 2, (map(\.y).min()! + map(\.y).max()!) / 2) }
}

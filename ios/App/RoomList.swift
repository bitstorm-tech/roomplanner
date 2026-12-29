import RoomPlan
import SwiftUI

/// Seiten, die sich aus der Liste öffnen.
enum Route: Hashable { case home(UUID), room(UUID) }

struct RoomList: View {
    /// Was gerade zur Löschung ansteht.
    private enum Deletion { case room(ScanRecord), home(Home) }

    @Environment(RoomStore.self) private var store
    @State private var path: [Route] = []
    @State private var scanning = false
    @State private var deletion: Deletion?

    var body: some View {
        NavigationStack(path: $path) {
            List {
                if !store.homes.isEmpty {
                    Section("Wohnungen") {
                        ForEach(store.homes) { home in
                            NavigationLink(value: Route.home(home.id)) { HomeRow(home: home, rooms: store.rooms(of: home)) }
                                .swipeActions { Button("Löschen") { deletion = .home(home) }.tint(.red) }
                        }
                    }
                }
                Section {
                    ForEach(store.singles) { record in
                        NavigationLink(value: Route.room(record.id)) { RoomRow(record: record) }
                            .swipeActions { Button("Löschen") { deletion = .room(record) }.tint(.red) }
                    }
                } header: { if !store.homes.isEmpty && !store.singles.isEmpty { Text("Einzelne Räume") } }
            }
            .overlay {
                if store.records.isEmpty {
                    ContentUnavailableView("Noch kein Raum", systemImage: "square.dashed", description: Text(RoomCaptureSession.isSupported
                        ? "Scanne einen Raum oder mehrere nacheinander, miss die wichtigen Wände mit dem Laser nach und schicke das Ergebnis an den Raumplaner."
                        : "Dieses Gerät hat keinen LiDAR-Sensor. Mit den Beispielen kannst du die App trotzdem ausprobieren."))
                }
            }
            .safeAreaInset(edge: .bottom) {
                Group {
                    if RoomCaptureSession.isSupported {
                        Button { scanning = true } label: { Text("Räume scannen").frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent)
                    } else {
                        HStack {
                            Button(action: openExample) { Text("Beispielraum").frame(maxWidth: .infinity) }
                            Button(action: openExampleHome) { Text("Beispielwohnung").frame(maxWidth: .infinity) }
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .controlSize(.large).padding()
            }
            .navigationTitle("Räume")
            .navigationDestination(for: Route.self) { route in
                switch route {
                case let .room(id): if let record = store.records.first(where: { $0.id == id }) { RoomDetail(record: record) { deletion = .room($0) } }
                case let .home(id): if let home = store.homes.first(where: { $0.id == id }) { HomeDetail(home: home) { deletion = .home($0) } }
                }
            }
            .fullScreenCover(isPresented: $scanning) { ScanScreen { path = $0.map { [$0] } ?? [] } }
        }
        .alert(deletionTitle, isPresented: Binding { deletion != nil } set: { if !$0 { deletion = nil } }, presenting: deletion) { item in
            switch item {
            case let .room(record): Button("Raum löschen", role: .destructive) { if store.delete(record) { leaveMissing() } }
            case let .home(home): Button("Wohnung löschen", role: .destructive) { if store.delete(home) { leaveMissing() } }
            }
            Button("Abbrechen", role: .cancel) {}
        } message: { item in
            switch item {
            case .room: Text("Scan, Lasermaße, Fotos und eine vorhandene Punktwolke werden dauerhaft von diesem Gerät gelöscht.")
            case let .home(home): Text("Alle \(home.places.count) Räume werden mit Scan, Lasermaßen, Fotos und Punktwolke dauerhaft von diesem Gerät gelöscht.")
            }
        }
        .alert("Fehler", isPresented: Binding { store.error != nil } set: { if !$0 { store.error = nil } }) {} message: { Text(store.error ?? "") }
    }

    private var deletionTitle: String {
        switch deletion {
        case let .room(record): "„\(record.name)“ löschen?"
        case let .home(home): "„\(home.name)“ löschen?"
        case nil: ""
        }
    }

    /// Schließt Seiten, deren Raum oder Wohnung es nicht mehr gibt.
    private func leaveMissing() {
        path.removeAll { route in
            switch route {
            case let .room(id): !store.records.contains { $0.id == id }
            case let .home(id): !store.homes.contains { $0.id == id }
            }
        }
    }

    private func openExample() {
        do { path = [.room(try store.add(.example, cloud: CloudFile(data: PointCloud.example.ply()), name: "Beispielraum").id)] } catch { store.error = error.localizedDescription }
    }

    private func openExampleHome() {
        do {
            let rooms = try RawScan.exampleHome.map { try store.add($0.raw, cloud: nil, name: $0.name) }, home = Home(name: "Beispielwohnung", places: rooms.map { .init(room: $0.id) })
            store.save(home)
            path = [.home(home.id)]
        } catch { store.error = error.localizedDescription }
    }
}

private struct HomeRow: View {
    let home: Home, rooms: [ScanRecord]

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(home.name)
            Text("\(rooms.count) Räume, \(decimal(rooms.reduce(0) { $0 + abs($1.adjusted.corners.signedArea) }, digits: 1)) m²").font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

struct RoomRow: View {
    let record: ScanRecord

    var body: some View {
        let plan = record.adjusted, open = plan.uncertainty.filter { $0 > AdjustedPlan.goal }.count
        VStack(alignment: .leading, spacing: 2) {
            Text(record.name)
            Text("\(decimal(abs(plan.corners.signedArea), digits: 1)) m², " + (open == 0 ? "alle Wände genau" : open == 1 ? "1 Wand noch ungenau" : "\(open) Wände noch ungenau"))
                .font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

import RoomPlan
import SwiftUI

struct RoomList: View {
    @Environment(RoomStore.self) private var store
    @State private var path: [UUID] = []
    @State private var scanning = false
    @State private var deleting: ScanRecord?

    var body: some View {
        NavigationStack(path: $path) {
            List {
                ForEach(store.records) { record in
                    NavigationLink(value: record.id) { RoomRow(record: record) }
                        .swipeActions { Button("Löschen") { deleting = record }.tint(.red) }
                }
            }
            .overlay {
                if store.records.isEmpty {
                    ContentUnavailableView("Noch kein Raum", systemImage: "square.dashed", description: Text(RoomCaptureSession.isSupported
                        ? "Scanne einen Raum, miss die wichtigen Wände mit dem Laser nach und schicke das Ergebnis an den Raumplaner."
                        : "Dieses Gerät hat keinen LiDAR-Sensor. Mit dem Beispielraum kannst du die App trotzdem ausprobieren."))
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button { RoomCaptureSession.isSupported ? (scanning = true) : openExample() } label: {
                    Text(RoomCaptureSession.isSupported ? "Raum scannen" : "Beispielraum öffnen").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent).controlSize(.large).padding()
            }
            .navigationTitle("Räume")
            .navigationDestination(for: UUID.self) { id in
                if let record = store.records.first(where: { $0.id == id }) {
                    RoomDetail(record: record) { deleting = $0 }
                }
            }
            .fullScreenCover(isPresented: $scanning) {
                ScanScreen { scan in path = [try store.add(scan.raw, cloud: scan.cloud, photos: scan.photos).id] }
            }
        }
        .alert("„\(deleting?.name ?? "")“ löschen?", isPresented: Binding { deleting != nil } set: { if !$0 { deleting = nil } }, presenting: deleting) { record in
            Button("Raum löschen", role: .destructive) {
                if store.delete(record) { path.removeAll { $0 == record.id } }
            }
            Button("Abbrechen", role: .cancel) {}
        } message: { _ in Text("Scan, Lasermaße, Fotos und eine vorhandene Punktwolke werden dauerhaft von diesem Gerät gelöscht.") }
        .alert("Fehler", isPresented: Binding { store.error != nil } set: { if !$0 { store.error = nil } }) {} message: { Text(store.error ?? "") }
    }

    private func openExample() {
        do { path = [try store.add(.example, cloud: CloudFile(data: PointCloud.example.ply()), name: "Beispielraum").id] } catch { store.error = error.localizedDescription }
    }
}

private struct RoomRow: View {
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

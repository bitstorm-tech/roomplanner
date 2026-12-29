import PhotosUI
import SwiftUI

/// Alle Fotos eines Raums, geordnet nach Flächen. Hier lassen sie sich ergänzen und löschen.
struct PhotosView: View {
    @Environment(RoomStore.self) private var store
    @Binding var record: ScanRecord
    @State private var gaps: [PhotoSurface] = []
    @State private var target: PhotoSurface?
    @State private var shooting = false
    @State private var picking = false
    @State private var picked: [PhotosPickerItem] = []
    @State private var shown: ScanPhoto?
    @State private var deletingAll = false

    var body: some View {
        List {
            ForEach(record.photoSurfaces, id: \.self) { surface in
                let photos = (record.photos ?? []).filter { $0.surfaces.contains(surface) }
                Section {
                    if !photos.isEmpty {
                        ScrollView(.horizontal) {
                            HStack {
                                ForEach(photos) { photo in
                                    Button { shown = photo } label: { PhotoThumbnail(url: store.file(of: photo, in: record)) }
                                        .accessibilityLabel("Foto \(record.title(of: surface)) öffnen")
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                    Menu("Foto hinzufügen") {
                        if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Aufnehmen", systemImage: "camera") { target = surface; shooting = true } }
                        Button("Aus der Mediathek", systemImage: "photo.on.rectangle") { target = surface; picking = true }
                    }
                } header: { Text(record.title(of: surface)) } footer: {
                    if !photos.isEmpty, gaps.contains(surface) { Text("Die Fotos zeigen nur einen kleinen Teil.").foregroundStyle(.orange) }
                }
            }
            if !(record.photos ?? []).isEmpty {
                Section { Button("Alle Fotos löschen", role: .destructive) { deletingAll = true } }
            }
        }
        .task(id: record.photos) { gaps = await record.photoGaps() ?? [] }
        .navigationTitle("Fotos")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenCover(isPresented: $shooting) { CameraPicker { if let image = $0 { add([image]) } }.ignoresSafeArea() }
        .photosPicker(isPresented: $picking, selection: $picked, maxSelectionCount: 5, matching: .images)
        .onChange(of: picked) {
            guard !picked.isEmpty else { return }
            let items = picked
            picked = []
            Task {
                var images: [UIImage] = []
                for item in items { if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data) { images.append(image) } }
                if images.count < items.count { store.error = "Nicht alle Bilder ließen sich aus der Mediathek laden." }
                add(images)
            }
        }
        .sheet(item: $shown) { photo in
            PhotoSheet(url: store.file(of: photo, in: record), title: photo.surfaces.map(record.title).joined(separator: ", ")) { store.delete([photo], from: &record) }
        }
        .confirmationDialog("Alle Fotos dieses Raums löschen?", isPresented: $deletingAll, titleVisibility: .visible) {
            Button("Löschen", role: .destructive) { store.delete(record.photos ?? [], from: &record) }
        } message: { Text("Grundriss und Lasermaße bleiben erhalten.") }
    }

    private func add(_ images: [UIImage]) {
        guard let target else { return }
        for image in images { store.add(image, of: target, to: &record) }
    }
}

extension ScanRecord {
    /// Flächen, von denen die Fotos zu wenig zeigen. nil, wenn der Scan keinen geschlossenen Raum ergibt.
    func photoGaps() async -> [PhotoSurface]? {
        let raw = raw, photos = photos ?? []
        return await Task.detached { try? SurfaceGrid(raw).gaps(photos) }.value
    }

    /// Alle Flächen, zu denen es Fotos geben kann, Türen und Fenster direkt nach ihrer Wand.
    var photoSurfaces: [PhotoSurface] {
        [.floor] + measured.corners.indices.flatMap { i in [.wall(i)] + measured.openings.indices.filter { measured.openings[$0].wall == i }.map { .opening($0) } } + [.ceiling]
    }

    func title(of surface: PhotoSurface) -> String {
        switch surface {
        case .floor: "Boden"
        case .ceiling: "Decke"
        case let .wall(i): "Wand \(i + 1)"
        case let .opening(k): measured.openings.indices.contains(k) ? "\(measured.openings[k].kind.title) in Wand \(measured.openings[k].wall + 1)" : "Öffnung \(k + 1)"
        }
    }

    /// "Decke, Wand 2 und 3 weitere"
    func titles(of surfaces: [PhotoSurface], limit: Int = 3) -> String {
        let rest = surfaces.count - limit
        // Eine einzelne übrige Fläche lässt sich ebenso gut nennen.
        return rest <= 1 ? surfaces.map(title).joined(separator: ", ") : surfaces.prefix(limit).map(title).joined(separator: ", ") + " und \(rest) weitere"
    }
}

private struct PhotoThumbnail: View {
    let url: URL
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color(.secondarySystemFill)
            if let image { Image(uiImage: image).resizable().scaledToFill() }
        }
        .frame(width: 96, height: 120)
        .clipShape(.rect(cornerRadius: 6))
        .task(id: url) { image = await Task.detached { UIImage(contentsOfFile: url.path)?.preparingThumbnail(of: CGSize(width: 288, height: 384)) }.value }
    }
}

private struct PhotoSheet: View {
    let url: URL, title: String
    let onDelete: () -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if let image = UIImage(contentsOfFile: url.path) { Image(uiImage: image).resizable().scaledToFit() } else { ContentUnavailableView("Das Bild fehlt", systemImage: "photo") }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .safeAreaInset(edge: .bottom) { Text(title).font(.subheadline).foregroundStyle(.secondary).multilineTextAlignment(.center).padding() }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Fertig") { dismiss() } }
                ToolbarItem(placement: .destructiveAction) { Button("Foto löschen", systemImage: "trash", role: .destructive) { onDelete(); dismiss() } }
            }
        }
    }
}

/// Kamera des Systems für ein einzelnes Foto.
private struct CameraPicker: UIViewControllerRepresentable {
    let onDone: (UIImage?) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let c = UIImagePickerController()
        c.sourceType = .camera
        c.delegate = context.coordinator
        return c
    }
    func updateUIViewController(_ c: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator { onDone($0); dismiss() } }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) { done(info[.originalImage] as? UIImage) }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

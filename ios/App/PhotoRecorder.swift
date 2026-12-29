import ARKit

/// Macht während des Scans von selbst Fotos und behält davon die besten je Fläche.
final class PhotoRecorder {
    /// Ein behaltenes Foto mit seiner Bilddatei im Zwischenordner.
    struct Taken { let photo: ScanPhoto; let file: URL }

    private static let folder = URL.temporaryDirectory.appending(path: "fotos")

    /// Entfernt Bilder abgebrochener Scans.
    static func clear() { try? FileManager.default.removeItem(at: folder) }

    private let session: ARSession
    private let queue = DispatchQueue(label: "Fotos", qos: .utility)
    private var timer: Timer?
    private var last: (time: Double, camera: PhotoCamera)?
    private var pool = PhotoPool(), busy = false
    /// Nur auf queue verwenden: Kamera zum gedrehten Bild und Aufnahmezeit je id.
    private var stored: [Int: (camera: PhotoCamera, time: Double)] = [:]
    private let image = PhotoImage()

    init(session: ARSession) { self.session = session }

    func start() {
        Self.clear()
        try? FileManager.default.createDirectory(at: Self.folder, withIntermediateDirectories: true)
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.capture() }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    /// Wählt die Fotos aus und liefert sie auf dem Haupt-Thread. correction rückt ihre Kameras so zurecht wie die Punktwolke.
    func finish(_ raw: RawScan, correction: DriftCorrection?, _ done: @escaping ([Taken]) -> Void) {
        stop()
        let shots = pool.shots
        queue.async(qos: .userInitiated, flags: .enforceQoS) { [self] in
            // Ohne geschlossenen Umriss gibt es auch keinen Raum, zu dem die Fotos gehören.
            let saved = shots.filter { stored[$0.id] != nil }, chosen = (try? SurfaceGrid(raw))?.choose(saved) ?? []
            let taken = chosen.map { c in Taken(photo: ScanPhoto(surfaces: c.surfaces, camera: stored[c.id].map { s in correction?.apply(s.camera, time: s.time) ?? s.camera }, blur: saved.first { $0.id == c.id }!.blur), file: Self.file(c.id)) }
            let kept = Set(chosen.map(\.id))
            for id in stored.keys where !kept.contains(id) { try? FileManager.default.removeItem(at: Self.file(id)) }
            DispatchQueue.main.async { done(taken) }
        }
    }

    private static func file(_ id: Int) -> URL { folder.appending(path: "\(id).jpg") }

    private func capture() {
        guard let frame = session.currentFrame, frame.timestamp != last?.time, case .normal = frame.camera.trackingState else { return }
        let size = frame.camera.imageResolution, time = frame.timestamp
        let camera = PhotoCamera(intrinsics: frame.camera.intrinsics, size: SIMD2(Double(size.width), Double(size.height)), transform: frame.camera.transform)
        defer { last = (time, camera) }
        // Nach einer Lücke ist die Bewegung unbekannt. Bilder nicht aufstauen: ARKit hat nur wenige davon.
        guard let last, time - last.time < 0.3, !busy else { return }
        guard let shot = pool.offer(camera, blur: camera.blur(since: last.camera, seconds: time - last.time, exposure: frame.camera.exposureDuration)) else { return }
        let buffer = frame.capturedImage
        busy = true
        queue.async { [weak self] in
            self?.store(buffer, camera, time, id: shot.id, dropped: shot.dropped)
            DispatchQueue.main.async { self?.busy = false }
        }
    }

    private func store(_ buffer: CVPixelBuffer, _ camera: PhotoCamera, _ time: Double, id: Int, dropped: Int?) {
        if let dropped {
            stored[dropped] = nil
            try? FileManager.default.removeItem(at: Self.file(dropped))
        }
        guard let (data, upright) = image.jpeg(buffer, camera: camera), (try? data.write(to: Self.file(id))) != nil else { return }
        stored[id] = (upright, time)
    }
}

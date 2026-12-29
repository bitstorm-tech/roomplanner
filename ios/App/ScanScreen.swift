import ARKit
import AVFoundation
import RoomPlan
import SwiftUI

/// Scan mit der Oberfläche von RoomPlan. Danach zeigt sie das 3D-Modell zur Kontrolle.
/// Weitere Räume folgen in derselben Aufnahme, so weiß das iPhone, wie sie zueinander liegen.
struct ScanScreen: View {
    /// Läuft am Ende, mit dem, was gespeichert ist.
    let onDone: (Route?) -> Void

    private enum Phase { case starting, scanning, processing, review(ScanResult), failed(String), noCamera }
    @Environment(RoomStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var phase = Phase.starting
    @State private var capture = CaptureController()
    @State private var chain = ScanChain()
    @State private var name = ""
    @State private var last: Route?
    @FocusState private var naming: Bool

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch phase {
            case .starting: ProgressView().tint(.white)
            case .noCamera: message("Kein Zugriff auf die Kamera", "Erlaube Raumscan in den Einstellungen den Zugriff auf die Kamera. Ohne sie ist kein Scan möglich.")
            case let .failed(text): message("Der Scan hat nicht geklappt", text + (last == nil ? "" : "\n\nDie bisherigen Räume sind gespeichert."))
            case .scanning, .processing, .review: CaptureView(controller: capture).ignoresSafeArea()
            }
            if case .processing = phase { ProgressView("Der Raum wird berechnet").tint(.white).foregroundStyle(.white).padding(24).background(.black.opacity(0.7), in: .rect(cornerRadius: 12)) }
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 12) {
                if case let .review(scan) = phase { review(scan) } else { controls }
            }
            .controlSize(.large).padding()
        }
        .task { await start() }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false; capture.close() }
    }

    @ViewBuilder private func review(_ scan: ScanResult) -> some View {
        VStack(spacing: 10) {
            Text((scan.cloud.file.map(summary) ?? "Keine Punktwolke: Das iPhone hat keine Tiefendaten geliefert. Der Raum selbst ist vollständig.") + "\n" + photoSummary(scan)).font(.subheadline)
            if chain.count > 0, scan.lost {
                Text("Das iPhone hat zwischendurch seine Lage verloren. Dieser Raum schließt deshalb nicht an die vorigen an.").font(.subheadline).foregroundStyle(.orange)
            }
            TextField("Name des Raums", text: $name).textFieldStyle(.roundedBorder).focused($naming).submitLabel(.done)
            Text("Für den nächsten Raum die App geöffnet lassen und mit dem iPhone in der Hand durch die offene Tür gehen. Dort auch einmal zurück in diesen Raum schwenken.").font(.footnote).foregroundStyle(.secondary)
        }
        .multilineTextAlignment(.center)
        .padding(12).background(.regularMaterial, in: .rect(cornerRadius: 12))
        HStack(spacing: 12) {
            Button { save(scan) { scanAgain() } } label: { Text("Nächster Raum").frame(maxWidth: .infinity) }.buttonStyle(.bordered).tint(.white)
            Button { save(scan) { close() } } label: { Text("Fertig").frame(maxWidth: .infinity) }.buttonStyle(.borderedProminent)
        }
        Button("Diesen Raum neu scannen", action: scanAgain).buttonStyle(.plain).foregroundStyle(.white)
    }

    private func summary(_ cloud: CloudFile) -> String {
        let size = "Punktwolke: \(CloudFile.size(cloud.data.count))"
        guard let drift = cloud.drift else { return size }
        return size + (drift < 0.005 ? ". Das iPhone kannte seine Lage durchgehend genau." : ". Bis zu \(decimal(drift * 100, digits: 0)) cm Verschiebung beim Gehen sind herausgerechnet.")
    }

    private func photoSummary(_ scan: ScanResult) -> String {
        guard var record = try? ScanRecord(name: "", raw: scan.raw), let grid = try? SurfaceGrid(scan.raw) else { return "" }
        record.photos = scan.photos.map(\.photo)
        let gaps = grid.gaps(record.photos!), count = scan.photos.count == 1 ? "1 Foto" : "\(scan.photos.count) Fotos"
        return gaps.isEmpty ? "\(count) zeigen alle Flächen." : "\(count). Zu wenig zu sehen: \(record.titles(of: gaps)). Das lässt sich danach ergänzen."
    }

    private var controls: some View {
        HStack {
            switch phase {
            case .starting, .processing, .review:
                Button("Abbrechen", action: close).buttonStyle(.bordered).tint(.white)
                Spacer()
            case .scanning:
                Button("Abbrechen", action: close).buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Fertig") { phase = .processing; capture.finish() }.buttonStyle(.borderedProminent)
            case .failed:
                Button("Schließen", action: close).buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Neu scannen", action: scanAgain).buttonStyle(.borderedProminent)
            case .noCamera:
                Button("Schließen", action: close).buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Einstellungen öffnen") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }.buttonStyle(.borderedProminent)
            }
        }
    }

    private func message(_ title: String, _ text: String) -> some View {
        VStack(spacing: 8) { Text(title).font(.headline); Text(text).multilineTextAlignment(.center) }.foregroundStyle(.white).padding(32)
    }

    private func start() async {
        capture.onResult = { result in
            switch result {
            case let .success(scan): name = scan.label ?? store.nextName; phase = .review(scan)
            case let .failure(error): phase = .failed(error.localizedDescription)
            }
        }
        guard await AVCaptureDevice.requestAccess(for: .video) else { return phase = .noCamera }
        phase = .scanning
        capture.begin()
    }

    private func scanAgain() {
        naming = false
        phase = .scanning
        capture.begin()
    }

    /// Speichert den Raum sofort, damit bei einem Abbruch später nichts verloren geht.
    private func save(_ scan: ScanResult, then next: () -> Void) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let record = try store.add(scan.raw, cloud: scan.cloud.file, photos: scan.photos, name: trimmed.isEmpty ? nil : trimmed)
            if scan.lost { chain = ScanChain() }
            capture.accepted()
            chain.add(record, scan.cloud.faces, to: store)
            last = chain.count > 1 ? .home(chain.home.id) : .room(record.id)
            next()
        } catch { phase = .failed(error.localizedDescription) }
    }

    private func close() {
        onDone(last)
        dismiss()
    }
}

/// Räume einer durchgehenden Aufnahme. Ab dem zweiten bilden sie eine Wohnung.
@MainActor
final class ScanChain {
    private(set) var home = Home(name: "")
    private var faces: [Alignment.Faces?] = []
    var count: Int { faces.count }

    func add(_ record: ScanRecord, _ new: Alignment.Faces?, to store: RoomStore) {
        home.places.append(home.places.last.map { .init(room: record.id, turn: $0.turn, shift: $0.shift, rise: $0.rise) } ?? .init(room: record.id))
        faces.append(new)
        guard count > 1 else { return }
        if home.name.isEmpty { home.name = store.nextHomeName }
        store.save(home)
        // Das Anlegen dauert bei vielen Räumen etwas, der nächste Scan beginnt solange schon.
        let faces = faces, start = home
        Task {
            let aligned = await Task.detached(priority: .userInitiated) { var h = start; h.align(faces); return h }.value
            // Inzwischen kann ein weiterer Raum dazugekommen oder etwas gelöscht oder umbenannt sein.
            guard aligned.places.count == self.count, var stored = store.homes.first(where: { $0.id == aligned.id }), stored.places.map(\.room) == aligned.places.map(\.room) else { return }
            self.home.places = aligned.places
            stored.places = aligned.places
            store.save(stored)
        }
    }
}

/// Was ein Scan liefert.
struct ScanResult {
    let raw: RawScan
    var cloud = CloudResult()
    var photos: [PhotoRecorder.Taken] = []
    /// Art des Raums, wenn RoomPlan sie erkannt hat.
    var label: String?
    /// Die Lage zu den vorigen Räumen ist unbekannt.
    var lost = false
}

private struct CaptureView: UIViewControllerRepresentable {
    let controller: CaptureController
    func makeUIViewController(context: Context) -> CaptureController { controller }
    func updateUIViewController(_ c: CaptureController, context: Context) {}
}

/// Hält die Kamerasitzung über alle Räume hinweg am Laufen, damit sie im selben Koordinatensystem liegen.
final class CaptureController: UIViewController, RoomCaptureViewDelegate {
    var onResult: (Result<ScanResult, Error>) -> Void = { _ in }
    private var session = ARSession()
    private var capture: RoomCaptureView?
    private var recorder: CloudRecorder?
    private var photos: PhotoRecorder?
    private var running = false, wanted = false, closed = false, broken = false
    /// lost gilt für den laufenden Raum. Was während der Vorschau passiert, trifft erst den nächsten, pending merkt sich solange den fertigen.
    private var watch = TrackingWatch(), lost = false, pending = false, watchTimer: Timer?, lastFrame = 0.0

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if wanted { run() }
    }

    /// Beginnt einen Raum. Ist die Ansicht noch nicht zu sehen, sobald sie es ist.
    func begin() {
        wanted = true
        if viewIfLoaded?.window != nil { run() }
    }

    func finish() {
        guard running else { return }
        running = false
        recorder?.stop()
        photos?.stop()
        capture?.captureSession.stop(pauseARSession: false)
    }

    /// Der Raum ist gespeichert, der nächste schließt an ihn an.
    func accepted() { pending = false }

    func close() {
        // Abgebrochen: Ein spätes Ergebnis interessiert niemanden mehr.
        closed = true
        wanted = false
        onResult = { _ in }
        watchTimer?.invalidate()
        finish()
        session.pause()
    }

    private func run() {
        guard !closed, !running else { return }
        wanted = false
        running = true
        // Neu gescannt: Ein verlorener Anschluss gilt weiter.
        lost = lost || pending
        pending = false
        if capture == nil || broken { setUp() }
        guard let scan = capture?.captureSession else { return }
        scan.run(configuration: .init())
        recorder = CloudRecorder(session: scan.arSession)
        recorder?.start()
        photos = PhotoRecorder(session: scan.arSession)
        photos?.start()
        startWatching()
    }

    /// Nach einem Fehler von RoomPlan geht es nur mit einer neuen Sitzung weiter, und damit ohne Anschluss an die vorigen Räume.
    private func setUp() {
        if broken { session.pause(); session = ARSession(); lost = true; broken = false }
        watch = TrackingWatch()
        capture?.removeFromSuperview()
        let v = RoomCaptureView(frame: view.bounds, arSession: session)
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.delegate = self
        view.addSubview(v)
        capture = v
    }

    private func startWatching() {
        guard watchTimer == nil else { return }
        watchTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.look() }
    }

    private func look() {
        guard let frame = session.currentFrame, frame.timestamp != lastFrame else { return }
        lastFrame = frame.timestamp
        let state: TrackingWatch.State = switch frame.camera.trackingState {
        case .normal: .known
        case .limited(.initializing): .starting
        case .limited(.relocalizing): .searching
        default: .limited
        }
        let t = frame.camera.transform
        watch.see(state, time: frame.timestamp, position: SIMD3(SIMD3(t.columns.3.x, t.columns.3.y, t.columns.3.z)), forward: -SIMD3(SIMD3(t.columns.2.x, t.columns.2.y, t.columns.2.z)))
        if watch.lost { lost = true; watch = TrackingWatch() }
    }

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        guard let error else { return true }
        fail(error)
        return false
    }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        if let error { return fail(error) }
        let raw = RawScan(processedResult), label = processedResult.label
        DispatchQueue.main.async { [self] in
            pending = lost
            self.lost = false
            let lost = pending
            guard let recorder, let photos else { return onResult(.success(ScanResult(raw: raw, label: label, lost: lost))) }
            recorder.finish { cloud in
                photos.finish(raw, correction: cloud.correction) { self.onResult(.success(ScanResult(raw: raw, cloud: cloud, photos: $0, label: label, lost: lost))) }
            }
        }
    }

    private func fail(_ error: Error) {
        DispatchQueue.main.async { [self] in
            running = false
            broken = true
            recorder?.stop()
            photos?.stop()
            onResult(.failure(error))
        }
    }
}

private extension CapturedRoom {
    /// Vorschlag für den Namen, wenn der Raum eindeutig einer Art angehört.
    var label: String? {
        let names = Set(sections.compactMap { s -> String? in
            switch s.label {
            case .livingRoom: "Wohnzimmer"
            case .bedroom: "Schlafzimmer"
            case .bathroom: "Bad"
            case .kitchen: "Küche"
            case .diningRoom: "Esszimmer"
            default: nil
            }
        })
        return names.count == 1 ? names.first : nil
    }
}

extension RawScan {
    init(_ room: CapturedRoom) {
        func surface(_ s: CapturedRoom.Surface, _ kind: Kind) -> Surface {
            // ARKit: y zeigt nach oben. Von oben gesehen zeigt -z dorthin, wo im Grundriss y liegt.
            let x = s.transform.columns.0, at = s.transform.columns.3
            return Surface(kind: kind, center: Vec(Double(at.x), -Double(at.z)), elevation: Double(at.y), direction: Vec(Double(x.x), -Double(x.z)),
                           width: Double(s.dimensions.x), height: Double(s.dimensions.y), curved: s.curve != nil)
        }
        surfaces = room.walls.map { surface($0, .wall) } + room.doors.map { surface($0, .door) } + room.windows.map { surface($0, .window) } + room.openings.map { surface($0, .passage) }
    }
}

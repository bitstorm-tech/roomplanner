import AVFoundation
import RoomPlan
import SwiftUI

/// Scan mit der Oberfläche von RoomPlan. Danach zeigt sie das 3D-Modell zur Kontrolle.
struct ScanScreen: View {
    /// Übernimmt den Scan. Wirft, wenn sich daraus kein Raum ergibt.
    let onDone: (ScanResult) throws -> Void

    private enum Phase { case starting, scanning, processing, review(ScanResult), failed(String), noCamera }
    @Environment(\.dismiss) private var dismiss
    @State private var phase = Phase.starting
    @State private var attempt = 0
    @State private var stopRequested = false

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch phase {
            case .starting: ProgressView().tint(.white)
            case .noCamera: message("Kein Zugriff auf die Kamera", "Erlaube Raumscan in den Einstellungen den Zugriff auf die Kamera. Ohne sie ist kein Scan möglich.")
            case let .failed(text): message("Der Scan hat nicht geklappt", text)
            case .scanning, .processing, .review:
                CaptureView(stop: stopRequested) { result in
                    switch result {
                    case let .success(scan): phase = .review(scan)
                    case let .failure(error): phase = .failed(error.localizedDescription)
                    }
                }
                .id(attempt)
                .ignoresSafeArea()
            }
            if case .processing = phase { ProgressView("Der Raum wird berechnet").tint(.white).foregroundStyle(.white).padding(24).background(.black.opacity(0.7), in: .rect(cornerRadius: 12)) }
        }
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: 12) {
                if case let .review(scan) = phase {
                    Text((scan.cloud.map(summary) ?? "Keine Punktwolke: Das iPhone hat keine Tiefendaten geliefert. Der Raum selbst ist vollständig.") + "\n" + photoSummary(scan))
                        .font(.subheadline).multilineTextAlignment(.center)
                        .padding(.horizontal, 12).padding(.vertical, 6).background(.regularMaterial, in: .rect(cornerRadius: 8))
                }
                controls.controlSize(.large)
            }
            .padding()
        }
        .task { await start() }
        .onAppear { UIApplication.shared.isIdleTimerDisabled = true }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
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

    @ViewBuilder private var controls: some View {
        HStack {
            switch phase {
            case .starting, .processing:
                Button("Abbrechen") { dismiss() }.buttonStyle(.bordered).tint(.white)
                Spacer()
            case .scanning:
                Button("Abbrechen") { dismiss() }.buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Fertig") { phase = .processing; stopRequested = true }.buttonStyle(.borderedProminent)
            case let .review(scan):
                Button("Neu scannen", action: restart).buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Übernehmen") {
                    do { try onDone(scan); dismiss() } catch { phase = .failed(error.localizedDescription) }
                }.buttonStyle(.borderedProminent)
            case .failed:
                Button("Schließen") { dismiss() }.buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Neu scannen", action: restart).buttonStyle(.borderedProminent)
            case .noCamera:
                Button("Schließen") { dismiss() }.buttonStyle(.bordered).tint(.white)
                Spacer()
                Button("Einstellungen öffnen") { UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!) }.buttonStyle(.borderedProminent)
            }
        }
    }

    private func message(_ title: String, _ text: String) -> some View {
        VStack(spacing: 8) { Text(title).font(.headline); Text(text).multilineTextAlignment(.center) }.foregroundStyle(.white).padding(32)
    }

    private func start() async {
        phase = await AVCaptureDevice.requestAccess(for: .video) ? .scanning : .noCamera
    }

    private func restart() {
        stopRequested = false
        attempt += 1
        phase = .scanning
    }
}

/// Was ein Scan liefert.
struct ScanResult {
    let raw: RawScan
    let cloud: CloudFile?
    var photos: [PhotoRecorder.Taken] = []
}

private struct CaptureView: UIViewControllerRepresentable {
    let stop: Bool
    let onResult: (Result<ScanResult, Error>) -> Void

    func makeUIViewController(context: Context) -> CaptureController {
        let c = CaptureController()
        c.onResult = onResult
        return c
    }
    func updateUIViewController(_ c: CaptureController, context: Context) {
        c.onResult = onResult
        if stop { c.finish() }
    }
}

final class CaptureController: UIViewController, RoomCaptureViewDelegate {
    var onResult: (Result<ScanResult, Error>) -> Void = { _ in }
    private var capture: RoomCaptureView?
    private var recorder: CloudRecorder?
    private var photos: PhotoRecorder?
    private var running = false

    override func viewDidLoad() {
        super.viewDidLoad()
        let v = RoomCaptureView(frame: view.bounds)
        v.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        v.delegate = self
        view.addSubview(v)
        capture = v
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !running else { return }
        running = true
        guard let scan = capture?.captureSession else { return }
        scan.run(configuration: .init())
        recorder = CloudRecorder(session: scan.arSession)
        recorder?.start()
        photos = PhotoRecorder(session: scan.arSession)
        photos?.start()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        // Abgebrochen: Ein spätes Ergebnis interessiert niemanden mehr.
        onResult = { _ in }
        finish()
    }

    func finish() {
        guard running else { return }
        running = false
        recorder?.stop()
        photos?.stop()
        capture?.captureSession.stop()
    }

    func captureView(shouldPresent roomDataForProcessing: CapturedRoomData, error: Error?) -> Bool {
        guard let error else { return true }
        report(.failure(error))
        return false
    }

    func captureView(didPresent processedResult: CapturedRoom, error: Error?) {
        if let error { return report(.failure(error)) }
        let raw = RawScan(processedResult)
        DispatchQueue.main.async { [self] in
            guard let recorder, let photos else { return onResult(.success(ScanResult(raw: raw, cloud: nil))) }
            photos.finish(raw) { taken in recorder.finish { self.onResult(.success(ScanResult(raw: raw, cloud: $0, photos: taken))) } }
        }
    }

    private func report(_ result: Result<ScanResult, Error>) {
        DispatchQueue.main.async { self.onResult(result) }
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

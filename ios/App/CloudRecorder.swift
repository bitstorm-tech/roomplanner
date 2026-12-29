import ARKit

/// Was die Tiefenbilder eines Raums ergeben.
struct CloudResult {
    /// nil ohne Tiefendaten.
    var file: CloudFile?
    /// Zum Anlegen an die übrigen Räume.
    var faces: Alignment.Faces?
    var correction: DriftCorrection?
}

/// Sammelt während des Scans die Tiefenbilder des LiDAR in einer Punktwolke. RoomPlan läuft davon unberührt weiter.
final class CloudRecorder {
    private let session: ARSession
    private let queue = DispatchQueue(label: "Punktwolke", qos: .utility)
    private var timer: Timer?
    private var lastFrame = 0.0, busy = false, misses = 0, requested = false
    /// Nur auf queue verwenden.
    private var cloud = SegmentedCloud()

    init(session: ARSession) { self.session = session }

    func start() {
        timer = Timer.scheduledTimer(withTimeInterval: 0.2, repeats: true) { [weak self] _ in self?.capture() }
    }

    func stop() {
        timer?.invalidate()
        timer = nil
    }

    /// Liefert das Ergebnis auf dem Haupt-Thread.
    func finish(_ done: @escaping (CloudResult) -> Void) {
        stop()
        // Das Ausrichten dauert ein bis einige Sekunden, solange wartet jemand.
        queue.async(qos: .userInitiated, flags: .enforceQoS) { [self] in
            let (merged, alignment, correction) = cloud.merged()
            var result = CloudResult(correction: correction)
            if merged.count > 0 {
                result.file = CloudFile(data: merged.ply(note: alignment.note), drift: alignment.note == nil ? nil : alignment.drift)
                result.faces = Alignment.faces(merged.points, camera: cloud.middle)
            }
            cloud = SegmentedCloud()
            DispatchQueue.main.async { done(result) }
        }
    }

    private func capture() {
        // Bilder nicht aufstauen: ARKit hat nur wenige davon.
        guard !busy, let frame = session.currentFrame, frame.timestamp != lastFrame, case .normal = frame.camera.trackingState else { return }
        lastFrame = frame.timestamp
        guard let depth = frame.sceneDepth else { return requestDepth() }
        let image = frame.camera.imageResolution, map = depth.depthMap, confidence = depth.confidenceMap
        let time = frame.timestamp, camera = DepthCamera(intrinsics: frame.camera.intrinsics, imageSize: SIMD2(Float(image.width), Float(image.height)),
                                 depthSize: SIMD2(Float(CVPixelBufferGetWidth(map)), Float(CVPixelBufferGetHeight(map))), transform: frame.camera.transform)
        busy = true
        queue.async { [weak self] in
            self?.add(map, confidence, camera, time)
            DispatchQueue.main.async { self?.busy = false }
        }
    }

    /// Liefert RoomPlans Sitzung von sich aus keine Tiefenbilder, werden sie einmal dazugeschaltet. Lage und Karte bleiben dabei erhalten.
    private func requestDepth() {
        misses += 1
        guard misses >= 5, !requested, ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth),
              let configuration = session.configuration as? ARWorldTrackingConfiguration else { return }
        requested = true
        configuration.frameSemantics.insert(.sceneDepth)
        session.run(configuration)
    }

    private func add(_ map: CVPixelBuffer, _ confidence: CVPixelBuffer?, _ camera: DepthCamera, _ time: Double) {
        guard CVPixelBufferGetPixelFormatType(map) == kCVPixelFormatType_DepthFloat32, let confidence else { return }
        CVPixelBufferLockBaseAddress(map, .readOnly)
        CVPixelBufferLockBaseAddress(confidence, .readOnly)
        defer {
            CVPixelBufferUnlockBaseAddress(map, .readOnly)
            CVPixelBufferUnlockBaseAddress(confidence, .readOnly)
        }
        let width = CVPixelBufferGetWidth(map), height = CVPixelBufferGetHeight(map)
        guard width == CVPixelBufferGetWidth(confidence), height == CVPixelBufferGetHeight(confidence),
              let depths = CVPixelBufferGetBaseAddress(map), let levels = CVPixelBufferGetBaseAddress(confidence) else { return }
        cloud.begin(time: time, camera: camera)
        let depthRow = CVPixelBufferGetBytesPerRow(map), levelRow = CVPixelBufferGetBytesPerRow(confidence)
        for y in 0..<height {
            let d = (depths + y * depthRow).assumingMemoryBound(to: Float32.self), c = (levels + y * levelRow).assumingMemoryBound(to: UInt8.self)
            for x in 0..<width where Int(c[x]) == ARConfidenceLevel.high.rawValue && d[x] > 0.1 && d[x] < 5 {
                cloud.add(camera.point(column: x, row: y, depth: d[x]))
            }
        }
    }
}

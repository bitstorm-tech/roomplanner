import CoreImage
import CoreVideo
import ImageIO
import simd
import XCTest
@testable import RaumKern

final class PhotoTests: XCTestCase {
    /// Kamera am Ort at mit Blick auf target, aufrecht gehalten. fov waagerecht in Grad.
    private func camera(_ at: SIMD3<Double>, _ target: SIMD3<Double>, size: SIMD2<Double> = SIMD2(1440, 1920), focal: Double = 1450) -> PhotoCamera {
        let forward = simd_normalize(target - at), side = simd_cross(forward, SIMD3(0, 0, 1))
        let right = simd_length(side) < 1e-6 ? SIMD3(1, 0, 0) : simd_normalize(side)
        return PhotoCamera(position: at, right: right, down: simd_cross(forward, right), focal: SIMD2(focal, focal), center: size / 2 - 0.5, size: size)
    }

    /// Rundgang im Beispielraum: an mehreren Stellen einmal im Kreis, dazu Boden und Decke.
    private func walk(pitches: [Double] = [-0.6, 0, 0.6]) throws -> [PhotoPool.Shot] {
        let corners = try RawScan.example.corners, floor = try RawScan.example.floor
        // Zwei Stellen im breiten und eine im schmalen Teil.
        let spots = [Vec(1.5, 1.4), Vec(1.6, 3.3), Vec(3.9, 1.3)].map { PlanMove([Vec(0, 0), Vec(0, 4.2), Vec(3.1, 4.2), Vec(3.1, 2.7), Vec(5, 2.7), Vec(5, 0)], onto: corners).apply($0) }
        var shots: [PhotoPool.Shot] = []
        for s in spots {
            for k in 0..<10 {
                for pitch in pitches {
                    let a = Double(k) / 10 * 2 * .pi, at = SIMD3(s.x, s.y, floor + 1.4)
                    shots.append(.init(id: shots.count, camera: camera(at, at + SIMD3(cos(a) * cos(pitch), sin(a) * cos(pitch), sin(pitch))), blur: 1))
                }
            }
        }
        return shots
    }

    func testCameraMatchesDepthCamera() {
        // Beide rechnen dasselbe: Bildpunkt und Abstand zu Raumpunkt und zurück.
        let turn = simd_float4x4(simd_quatf(angle: 0.7, axis: simd_normalize(SIMD3(0.3, 1, -0.2)))), k = simd_float3x3(SIMD3(1450, 0, 0), SIMD3(0, 1440, 0), SIMD3(955, 722, 1))
        var t = turn
        t.columns.3 = SIMD4(1, 1.4, -2, 1)
        let depth = DepthCamera(intrinsics: k, imageSize: SIMD2(1920, 1440), depthSize: SIMD2(1920, 1440), transform: t), photo = PhotoCamera(intrinsics: k, size: SIMD2(1920, 1440), transform: t)
        let at = photo.project(SIMD3<Double>(depth.point(column: 300, row: 1100, depth: 2.5)))!
        XCTAssertEqual(at.x, 300, accuracy: 0.05)
        XCTAssertEqual(at.y, 1100, accuracy: 0.05)
    }

    func testImageAndCameraTurnTogether() throws {
        // Das iPhone hochkant, der Sensor liegt quer. Ein roter Fleck markiert einen Punkt im Raum, er muss nach dem Drehen an derselben Raumstelle liegen.
        for turns in 0..<4 {
            let upright = camera(SIMD3(0, 0, 1.4), SIMD3(3, 0.4, 1.2), size: turns % 2 == 0 ? SIMD2(2400, 1800) : SIMD2(1800, 2400), focal: 1600)
            let sensor = upright.turned(-turns), spot = SIMD3(3, 0.9, 1.9), at = try XCTUnwrap(sensor.project(spot))
            XCTAssertEqual(sensor.size, SIMD2(2400, 1800))
            XCTAssertEqual(sensor.turnsToUpright, turns)
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, 2400, 1800, kCVPixelFormatType_32BGRA, [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary, &buffer)
            let b = try XCTUnwrap(buffer)
            CVPixelBufferLockBaseAddress(b, [])
            let row = CVPixelBufferGetBytesPerRow(b), base = CVPixelBufferGetBaseAddress(b)!.assumingMemoryBound(to: UInt8.self)
            for y in 0..<1800 {
                for x in 0..<2400 {
                    let red = abs(Double(x) - at.x) < 20 && abs(Double(y) - at.y) < 20, p = base + y * row + x * 4
                    p[0] = red ? 0 : 200; p[1] = red ? 0 : 200; p[2] = red ? 255 : 200; p[3] = 255
                }
            }
            CVPixelBufferUnlockBaseAddress(b, [])
            let photo = try XCTUnwrap(PhotoImage().jpeg(b, camera: sensor))
            XCTAssertEqual(max(photo.camera.size.x, photo.camera.size.y), 1920)
            let image = try XCTUnwrap(CGImageSourceCreateWithData(photo.data as CFData, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) })
            XCTAssertEqual(Double(image.width), photo.camera.size.x)
            XCTAssertEqual(Double(image.height), photo.camera.size.y)
            // Schwerpunkt der roten Bildpunkte.
            var pixels = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let context = CGContext(data: &pixels, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            var sum = SIMD2(0.0, 0.0), n = 0.0
            for y in 0..<image.height { for x in 0..<image.width where pixels[(y * image.width + x) * 4 + 1] < 80 { sum += SIMD2(Double(x), Double(y)); n += 1 } }
            let expected = try XCTUnwrap(photo.camera.project(spot))
            XCTAssertGreaterThan(n, 500)
            XCTAssertEqual(sum.x / n, expected.x, accuracy: 1.5, "\(turns) Vierteldrehungen")
            XCTAssertEqual(sum.y / n, expected.y, accuracy: 1.5, "\(turns) Vierteldrehungen")
        }
    }

    func testPoolPrefersSharpAndDistinctViews() {
        var pool = PhotoPool(limit: 3)
        let a = camera(SIMD3(0, 0, 1.4), SIMD3(2, 0, 1.4))
        XCTAssertEqual(pool.offer(a, blur: 4)?.id, 0)
        XCTAssertNil(pool.offer(a, blur: 3.9), "kaum schärfer lohnt nicht")
        let better = pool.offer(camera(SIMD3(0.1, 0, 1.4), SIMD3(2, 0, 1.4)), blur: 1)
        XCTAssertEqual(better?.id, 1)
        XCTAssertEqual(better?.dropped, 0)
        XCTAssertNil(pool.offer(camera(SIMD3(0, 0, 1.4), SIMD3(-2, 0, 1.4)), blur: 20), "verwackelt")
        XCTAssertNotNil(pool.offer(camera(SIMD3(0, 0, 1.4), SIMD3(-2, 0, 1.4)), blur: 1))
        XCTAssertNotNil(pool.offer(camera(SIMD3(0, 0, 1.4), SIMD3(0, 2, 1.4)), blur: 1))
        _ = pool.offer(camera(SIMD3(0.5, 0, 1.4), SIMD3(2.5, 0, 1.4)), blur: 0.5)
        XCTAssertEqual(pool.shots.count, 3)
    }

    func testBlurGrowsWithTurning() {
        let a = camera(SIMD3(0, 0, 1.4), SIMD3(2, 0, 1.4)), b = camera(SIMD3(0, 0, 1.4), SIMD3(2 * cos(0.02), 2 * sin(0.02), 1.4))
        XCTAssertEqual(a.blur(since: a, seconds: 0.1, exposure: 1 / 60), 0, accuracy: 1e-3)
        // 0,2 rad/s über 1/60 s bei 1450 Bildpunkten Brennweite.
        XCTAssertEqual(b.blur(since: a, seconds: 0.1, exposure: 1 / 60), 4.83, accuracy: 0.05)
    }

    func testChoosesFewPhotosThatShowEverything() throws {
        let grid = try SurfaceGrid(.example), shots = try walk(), chosen = grid.choose(shots)
        XCTAssertLessThanOrEqual(chosen.count, 24)
        let photos = chosen.map { c in ScanPhoto(surfaces: c.surfaces, camera: shots[c.id].camera, blur: 1) }
        XCTAssertEqual(grid.gaps(photos), [])
        XCTAssertEqual(Set(photos.flatMap(\.surfaces)), Set(grid.surfaces))
        print("Beispielraum: \(chosen.count) von \(shots.count) Fotos")
    }

    func testReportsWhatIsMissing() throws {
        let grid = try SurfaceGrid(.example), shots = try walk(pitches: [-0.6]), chosen = grid.choose(shots)
        var photos = chosen.map { c in ScanPhoto(surfaces: c.surfaces, camera: shots[c.id].camera, blur: 1) }
        XCTAssertTrue(grid.gaps(photos).contains(.ceiling), "nach unten gehalten fehlt die Decke")
        photos.append(ScanPhoto(surfaces: [.ceiling]))
        XCTAssertFalse(grid.gaps(photos).contains(.ceiling), "ein eigenes Foto schließt die Lücke")
        XCTAssertEqual(grid.gaps([]), grid.surfaces)
    }

    func testWallsHideWhatIsBehindThem() throws {
        // Aus dem schmalen Teil des L sieht niemand die obere Wand, auch wenn die Kamera dorthin zeigt.
        let corners = try RawScan.example.corners, floor = try RawScan.example.floor, plan = try ScannedPlan(.example)
        let move = PlanMove(plan.corners, onto: corners), grid = try SurfaceGrid(.example)
        let eye = move.apply(Vec(4.8, 2.4)), target = move.apply(Vec(1.5, 4.1))
        let shot = PhotoPool.Shot(id: 0, camera: camera(SIMD3(eye.x, eye.y, floor + 1.4), SIMD3(target.x, target.y, floor + 1.4)), blur: 0)
        let top = plan.corners.indices.first { plan.corners[$0].y > 4 && plan.corners.at($0 + 1).y > 4 }!
        XCTAssertFalse(grid.choose([shot]).flatMap(\.surfaces).contains(.wall(top)))
    }

    func testSurfaceNames() {
        for s in [PhotoSurface.floor, .ceiling, .wall(0), .opening(11)] { XCTAssertEqual(PhotoSurface(rawValue: s.rawValue), s) }
        XCTAssertEqual(PhotoSurface.wall(0).rawValue, "wall1")
        for s in ["wall", "wall0", "dach"] { XCTAssertNil(PhotoSurface(rawValue: s)) }
    }

    func testPackageKeepsPhotosAndMovesCamerasIntoPlan() throws {
        var record = try ScanRecord(name: "Beispielraum", raw: .example)
        let corner = try RawScan.example.corners[2], floor = try RawScan.example.floor
        record.photos = [
            ScanPhoto(surfaces: [.floor, .wall(0)], camera: camera(SIMD3(corner.x, corner.y, floor + 1.5), SIMD3(corner.x + 1, corner.y, floor + 1.5))),
            ScanPhoto(surfaces: [.opening(0)]),
        ]
        let images = [try tinyJPEG(red: 0.8), try tinyJPEG(red: 0.2)], photos = record.photos!
        let data = try ScanPackage.data(record) { photo in images[photos.firstIndex(of: photo)!] }

        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString), file = folder.appending(path: "a.zip")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try data.write(to: file)
        let unzip = Process()
        unzip.executableURL = URL(filePath: "/usr/bin/unzip")
        unzip.arguments = ["-q", file.path, "-d", folder.path]
        try unzip.run()
        unzip.waitUntilExit()
        XCTAssertEqual(unzip.terminationStatus, 0, "Prüfsummen und Aufbau stimmen")
        XCTAssertEqual(try Data(contentsOf: folder.appending(path: "fotos/002.jpg")), images[1])
        XCTAssertEqual(try JSONDecoder().decode(ScanFile.self, from: Data(contentsOf: folder.appending(path: "scan.json"))), ScanFile(record))

        let list = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: folder.appending(path: "fotos.json"))) as? [String: [[String: Any]]])["photos"]!
        XCTAssertEqual(list[0]["surfaces"] as? [String], ["floor", "wall1"])
        XCTAssertNil(list[1]["camera"])
        let position = try XCTUnwrap((list[0]["camera"] as? [String: Any])?["position"] as? [Double]), expected = record.adjusted.corners[2]
        XCTAssertEqual(position[0], expected.x, accuracy: 0.03)
        XCTAssertEqual(position[1], expected.y, accuracy: 0.03)
        XCTAssertEqual(position[2], 1.5, accuracy: 1e-3)

        // Beispiel für "bun test".
        if ProcessInfo.processInfo.environment["BEISPIEL_SCHREIBEN"] != nil {
            try data.write(to: URL(filePath: #filePath).appending(path: "../../../../../tests/beispiel.raumscan").standardizedFileURL)
        }
    }

    func testOldRecordsStillLoad() throws {
        let record = try ScanRecord(name: "Alt", raw: .example), data = try JSONEncoder().encode(record)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("photos"))
        XCTAssertNil(try JSONDecoder().decode(ScanRecord.self, from: data).photos)
    }

    private func tinyJPEG(red: CGFloat) throws -> Data {
        let image = CIImage(color: CIColor(red: red, green: 0.5, blue: 0.4)).cropped(to: CGRect(x: 0, y: 0, width: 48, height: 64))
        return try XCTUnwrap(CIContext().jpegRepresentation(of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!))
    }
}

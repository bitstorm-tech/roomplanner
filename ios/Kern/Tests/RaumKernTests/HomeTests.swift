import CoreImage
import simd
import XCTest
@testable import RaumKern

final class HomeTests: XCTestCase {
    /// Zwei Räume mit einer 12 cm dicken Zwischenwand und offener Tür darin. Alle Flächen, die man aus einem Raum sieht, als Punkte.
    private struct TwoRooms {
        static let wall = 0.12, a = [Vec(0, 0), Vec(0, 3), Vec(3, 3), Vec(3, 0)], b = [Vec(3.12, 0), Vec(3.12, 3), Vec(6, 3), Vec(6, 0)], height = 2.4
        static let door = 1.0...1.9, top = 2.0

        /// Punkt, den der Strahl trifft: Quader der beiden Räume, verbunden durch die Tür.
        static func hit(_ o: SIMD3<Double>, _ d: SIMD3<Double>) -> SIMD3<Double>? {
            var o = o, left = o.x < 3.06
            for _ in 0..<2 {
                let low = SIMD3(left ? 0 : 3.12, 0, 0), high = SIMD3(left ? 3 : 6, 3, height)
                var t = Double.infinity, axis = 0
                for i in 0..<3 where abs(d[i]) > 1e-9 { let s = ((d[i] > 0 ? high[i] : low[i]) - o[i]) / d[i]; if s < t { t = s; axis = i } }
                let p = o + d * t
                guard axis == 0, (d.x > 0) == left, door.contains(p.y), p.z < top else { return p }
                // Durch die Tür, die Laibung bleibt außen vor.
                let q = p + d * (wall / abs(d.x))
                guard door.contains(q.y), q.z < top, q.z > 0 else { return nil }
                o = q
                left.toggle()
            }
            return nil
        }

        static func cloud(_ stands: [SIMD3<Double>], _ random: inout SimulatedScan.Random, moved: (SIMD3<Double>) -> SIMD3<Double>) -> PointCloud {
            var cloud = PointCloud()
            for o in stands {
                for k in 0..<90_000 {
                    // Jeder dritte Strahl geht zur Tür, dort überlappen sich die Räume.
                    let door = SIMD3(3.06, Double.random(in: 0.9...2, using: &random), Double.random(in: 0...2.1, using: &random))
                    let d = simd_normalize(k % 3 == 0 ? door - o : SIMD3(random.normal(), random.normal(), random.normal()))
                    guard let p = hit(o, d), simd_distance(p, o) < 5 else { continue }
                    let q = SIMD3<Float>(moved(p + d * (0.005 * random.normal())))
                    cloud.add(PointCloud.Point(position: q, hits: 2))
                }
            }
            return cloud
        }
    }

    func testRoomsLieBesideEachOtherDespiteDrift() throws {
        var worst = 0.0, before = 0.0
        let lock = NSLock()
        DispatchQueue.concurrentPerform(iterations: 3) { trial in
            var random = SimulatedScan.Random(s: UInt64(3 + trial))
            // Bis zum zweiten Raum hat sich das iPhone um Zentimeter und ein halbes Grad verschätzt.
            let yaw = [0.008, -0.006, 0.004][trial], drift = [Vec(0.03, -0.025), Vec(-0.035, 0.02), Vec(-0.02, -0.03)][trial], rise = 0.015
            let turn = simd_double3x3(simd_quatd(angle: yaw, axis: SIMD3(0, 0, 1)))
            func off(_ p: SIMD3<Double>) -> SIMD3<Double> { turn * p + SIMD3(drift.x, drift.y, rise) }
            let first = TwoRooms.cloud([SIMD3(1.5, 1.5, 1.4), SIMD3(2.2, 1.4, 1.5), SIMD3(1, 2, 1.4)], &random) { $0 }
            let second = TwoRooms.cloud([SIMD3(4.5, 1.5, 1.4), SIMD3(3.8, 1.4, 1.5), SIMD3(5, 1, 1.4)], &random, moved: off)
            let faces = [Alignment.faces(first.points, camera: SIMD3(1.5, 1.6, 1.4)), Alignment.faces(second.points, camera: off(SIMD3(4.4, 1.3, 1.4)))]
            var home = Home(name: "W", places: [.init(room: UUID()), .init(room: UUID())])
            home.align(faces)
            let truth = TwoRooms.a + TwoRooms.b, seen = TwoRooms.a.map(home.places[0].apply) + TwoRooms.b.map { v in let p = off(SIMD3(v.x, v.y, 0)); return home.places[1].apply(Vec(p.x, p.y)) }
            // Wo die Wohnung insgesamt liegt, ist gleichgültig.
            let move = PlanMove(seen, onto: truth), miss = zip(seen, truth).map { (move.apply($0) - $1).length }.max()!
            let raw = TwoRooms.a + TwoRooms.b.map { v in let p = off(SIMD3(v.x, v.y, 0)); return Vec(p.x, p.y) }, still = PlanMove(raw, onto: truth)
            lock.lock(); defer { lock.unlock() }
            before = max(before, zip(raw, truth).map { (still.apply($0) - $1).length }.max()!)
            worst = max(worst, miss)
            XCTAssertEqual(home.places[1].rise - home.places[0].rise, -rise, accuracy: 0.004)
        }
        print("Zwei Räume: größter Fehler der Ecken vorher \(Int(before * 1000)) mm, nachher \(Int((worst * 1000).rounded())) mm")
        XCTAssertGreaterThan(before, 0.02)
        XCTAssertLessThan(worst, 0.012)
    }

    func testBothSidesOfThinWallStayApart() {
        // Zwei Räume beiderseits einer 6 cm dünnen Wand, ohne Sicht aufeinander. Nichts darf sie zusammenziehen.
        func side(_ x: Float) -> [PointCloud.Point] { stride(from: Float(0), to: 2, by: 0.01).flatMap { y in stride(from: Float(0), to: 2, by: 0.01).map { .init(position: SIMD3(x, y, $0), hits: 3) } } }
        let alignment = Alignment(rooms: [Alignment.faces(side(3), camera: SIMD3(1.5, 1, 1.4)), Alignment.faces(side(3.06), camera: SIMD3(4.5, 1, 1.4))])
        XCTAssertLessThan(alignment.drift, 1e-6)
    }

    func testRoomWithoutCloudFollowsThePreviousOne() {
        var home = Home(name: "W", places: (0..<3).map { _ in .init(room: UUID()) })
        home.align([nil, nil, nil])
        XCTAssertEqual(home.places.map(\.shift), [Vec(0, 0), Vec(0, 0), Vec(0, 0)])
    }

    func testPhotosMoveWithTheirSegment() {
        let a = SegmentedCloud.Segment(camera: SIMD3(1, 0, 1), points: [], from: 0, to: 2), b = SegmentedCloud.Segment(camera: SIMD3(2, 0, 1), points: [], from: 2.2, to: 5)
        var alignment = Alignment([])
        alignment.moves = [.init(), .init(turn: SIMD3(0, 0, .pi / 2), shift: SIMD3(0.1, 0, 0))]
        let correction = DriftCorrection([a, b], alignment)
        let camera = PhotoCamera(position: SIMD3(3, 0, 1), right: SIMD3(1, 0, 0), down: SIMD3(0, 0, -1), focal: SIMD2(100, 100), center: SIMD2(50, 50), size: SIMD2(101, 101))
        XCTAssertEqual(correction.apply(camera, time: 1), camera)
        let moved = correction.apply(camera, time: 9)
        XCTAssertLessThan(simd_distance(moved.position, SIMD3(2.1, 1, 1)), 1e-9)
        XCTAssertLessThan(simd_distance(moved.right, SIMD3(0, 1, 0)), 1e-9)
        XCTAssertEqual(DriftCorrection([], Alignment([])).apply(camera, time: 1), camera, "ohne Punktwolke bleibt alles")
    }

    func testNoticesLostTracking() {
        let ahead = SIMD3(1.0, 0, 0)
        func walk(_ steps: [(TrackingWatch.State, Double, Double)]) -> Bool {
            var w = TrackingWatch()
            for (state, time, x) in steps { w.see(state, time: time, position: SIMD3(x, 0, 1), forward: ahead) }
            return w.lost
        }
        XCTAssertFalse(walk([(.starting, 0, 0), (.starting, 2, 0), (.known, 3, 0), (.known, 4, 1), (.limited, 5, 1.5), (.known, 6, 2)]))
        XCTAssertFalse(walk([(.known, 0, 5), (.starting, 0.2, 5), (.known, 0.4, 5.1)]), "kurzes Aufblitzen beim nächsten Raum")
        XCTAssertTrue(walk([(.known, 0, 5), (.starting, 0.2, 0), (.starting, 1.2, 0), (.known, 1.4, 0)]))
        XCTAssertTrue(walk([(.known, 0, 5), (.known, 0.1, 0)]))
        XCTAssertTrue(walk([(.known, 0, 5), (.searching, 1, 5)]))
        XCTAssertTrue(walk([(.known, 0, 5), (.limited, 1, 5), (.known, 30, 5)]))
    }

    /// Dieselbe Datei prüft "bun test" gegen import_home.
    func testHomePackage() throws {
        let turn = 0.3
        var records = try RawScan.exampleHome.map { try ScanRecord(name: $0.name, raw: $0.raw) }
        let eye = Vec(1, 2.4).rotated(turn), right = Vec(1, 0).rotated(turn)
        records[1].photos = [ScanPhoto(surfaces: [.wall(1), .opening(1)], camera: PhotoCamera(position: SIMD3(eye.x, eye.y, 0.2), right: SIMD3(right.x, right.y, 0), down: SIMD3(0, 0, -1), focal: SIMD2(40, 40), center: SIMD2(23.5, 31.5), size: SIMD2(48, 64)))]
        let home = Home(name: "Testwohnung", places: records.map { .init(room: $0.id) }), file = try HomeFile(home, records)

        // Im Grundriss der App stehen die Räume gerade und mit ihren Wänden dazwischen.
        let outlines = file.outlines
        XCTAssertEqual(outlines[1].map(\.y).min()! - outlines[0].map(\.y).max()!, 0.12, accuracy: 0.001)
        XCTAssertEqual(outlines[2].map(\.x).min()! - outlines[1].map(\.x).max()!, 0.12, accuracy: 0.001)

        let url = FileManager.default.temporaryDirectory.appending(path: "\(UUID()).raumscan")
        defer { try? FileManager.default.removeItem(at: url) }
        let image = CIImage(color: CIColor(red: 0.7, green: 0.5, blue: 0.4)).cropped(to: CGRect(x: 0, y: 0, width: 48, height: 64))
        let jpeg = try XCTUnwrap(CIContext().jpegRepresentation(of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!))
        try ScanPackage.write(home, records, to: url) { _, _ in jpeg }
        let list = Process(), pipe = Pipe()
        list.executableURL = URL(filePath: "/usr/bin/unzip")
        list.arguments = ["-t", url.path]
        list.standardOutput = pipe
        try list.run()
        let text = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        list.waitUntilExit()
        XCTAssertEqual(list.terminationStatus, 0)
        for name in ["wohnung.json", "fotos.json", "fotos/2-001.jpg"] { XCTAssertTrue(text.contains(name), name) }
        if ProcessInfo.processInfo.environment["BEISPIEL_SCHREIBEN"] != nil {
            try Data(contentsOf: url).write(to: URL(filePath: #filePath).appending(path: "../../../../../tests/wohnung.raumscan").standardizedFileURL)
        }
    }
}

import Foundation
import simd
import XCTest
@testable import RaumKern

final class ProjectionTests: XCTestCase {
    /// Raum von 1,1 x 1,4 m mit Vorwand in der Ecke, auf Wunsch gedreht. Zusätzlich lose Flächen zum Verwechseln.
    private func room(turn: Double = 0, box: (from: Double, to: Double, depth: Double, height: Double)? = (0.7, 1.4, 0.2, 1.2), front: Bool = true, extra: (inout Builder) -> Void = { _ in }) -> (RawScan, [PointCloud.Point]) {
        let corners = [Vec(0, 0), Vec(0, 1.4), Vec(1.1, 1.4), Vec(1.1, 0)]
        let raw = RawScan(surfaces: corners.indices.map { i in
            let a = corners[i], b = corners.at(i + 1)
            return .init(kind: .wall, center: ((a + b) * 0.5).rotated(turn) + Vec(3, -1), elevation: -0.2, direction: (b - a).rotated(turn), width: (b - a).length, height: 2.2)
        })
        var b = Builder()
        for i in corners.indices { b.plane(corners[i], corners.at(i + 1), 0...2.2) }
        b.level(0...1.1, 0...1.4, 0)
        if let box {
            b.level(0...box.depth, box.from...box.to, box.height)
            if front {
                b.plane(Vec(box.depth, box.from), Vec(box.depth, box.to), 0...box.height)
                b.plane(Vec(0, box.from), Vec(box.depth, box.from), 0...box.height)
                b.plane(Vec(0, box.to), Vec(box.depth, box.to), 0...box.height)
            }
            // Was hinter der Vorwand liegt, sieht der Scan nicht.
            b.points.removeAll { front && $0.x < box.depth - 0.03 && $0.y > box.from + 0.03 && $0.y < box.to - 0.03 && $0.z < box.height - 0.03 }
        }
        extra(&b)
        return (raw, b.points.map { p in
            let q = Vec(p.x, p.y).rotated(turn) + Vec(3, -1)
            return .init(position: SIMD3(Float(q.x), Float(q.y), Float(p.z - 1.3)), hits: 8)
        })
    }
    private struct Builder {
        var points: [SIMD3<Double>] = []
        private var seed: UInt64 = 7
        private mutating func noise() -> Double { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return (Double(seed >> 40) / Double(1 << 24) - 0.5) * 0.008 }
        mutating func plane(_ a: Vec, _ b: Vec, _ z: ClosedRange<Double>) {
            let u = (b - a).unit
            for s in stride(from: 0, through: (b - a).length, by: 0.01) { for h in stride(from: z.lowerBound, through: z.upperBound, by: 0.01) {
                let e = noise(), p = a + u * s
                points.append(SIMD3(p.x - u.y * e, p.y + u.x * e, h))
            } }
        }
        mutating func level(_ x: ClosedRange<Double>, _ y: ClosedRange<Double>, _ z: Double) {
            for a in stride(from: x.lowerBound, through: x.upperBound, by: 0.01) { for b in stride(from: y.lowerBound, through: y.upperBound, by: 0.01) { points.append(SIMD3(a, b, z + noise())) } }
        }
    }

    func testFindsBoxInCorner() throws {
        for turn in [0, 0.4, 2.5] {
            let (raw, points) = room(turn: turn), plan = try ScannedPlan(raw), found = try Projection.find(in: points, scan: raw)
            XCTAssertEqual(found.count, 1)
            let p = try XCTUnwrap(found.first)
            XCTAssertEqual(plan.corners.wallLengths[p.wall], 1.4, accuracy: 1e-6)
            XCTAssertEqual(p.scanned.width, 0.7, accuracy: 0.006)
            XCTAssertEqual(p.scanned.depth, 0.2, accuracy: 0.004)
            XCTAssertEqual(p.scanned.height, 1.2, accuracy: 0.004)
            XCTAssertTrue(p.flushRight)
            XCTAssertFalse(p.flushLeft)
        }
    }

    func testFindsFreeStandingBox() throws {
        let (raw, points) = room(box: (0.3, 0.9, 0.15, 0.9)), p = try XCTUnwrap(Projection.find(in: points, scan: raw).first)
        XCTAssertEqual(p.scanned.offset, 0.3, accuracy: 0.006)
        XCTAssertEqual(p.scanned.width, 0.6, accuracy: 0.006)
        XCTAssertFalse(p.flushLeft || p.flushRight)
    }

    func testIgnoresBasinAndEmptyRoom() throws {
        let (raw, empty) = room(box: nil)
        XCTAssertEqual(try Projection.find(in: empty, scan: raw), [])
        let (scan, basin) = room(box: (0.7, 1.4, 0.4, 0.85), front: false)
        XCTAssertEqual(try Projection.find(in: basin, scan: scan), [])
    }

    func testToiletInFrontDoesNotMatter() throws {
        let (raw, points) = room { b in
            b.level(0.2...0.74, 0.85...1.2, 0.43)
            b.points.removeAll { abs($0.x - 0.2) < 0.02 && $0.y > 0.86 && $0.y < 1.19 && $0.z < 0.42 }
        }
        let found = try Projection.find(in: points, scan: raw)
        XCTAssertEqual(found.count, 1)
        XCTAssertEqual(found[0].scanned.depth, 0.2, accuracy: 0.005)
    }

    func testMeasuredSizeWins() {
        var p = Projection(wall: 0, scanned: .init(offset: 0.7, width: 0.7, depth: 0.2, height: 1.2), flushLeft: false, flushRight: true)
        XCTAssertEqual(p.size(wallLength: 1.36).offset, 0.66, accuracy: 1e-9)
        p.laser = .init(width: 0.72, depth: 0.21)
        let s = p.size(wallLength: 1.36)
        XCTAssertEqual(s.offset, 0.64, accuracy: 1e-9)
        XCTAssertEqual([s.width, s.depth, s.height], [0.72, 0.21, 1.2])
    }

    func testFileContainsChosenProjections() throws {
        var record = try ScanRecord(name: "Beispiel", raw: .example)
        XCTAssertFalse(String(decoding: try ScanFile(record).data, as: UTF8.self).contains("projections"))
        record.projections = try Projection.find(in: Array(PointCloud.example.points), scan: .example)
        XCTAssertEqual(record.projections?.count, 1)
        let p = try XCTUnwrap(ScanFile(record).projections?.first)
        XCTAssertEqual(p.wall, 2)
        XCTAssertEqual(p.width, 0.9, accuracy: 0.03)
        XCTAssertEqual(p.offset + p.width, record.adjusted.corners.wallLengths[1], accuracy: 2e-4)
        XCTAssertEqual(try JSONDecoder().decode(ScanRecord.self, from: JSONEncoder().encode(record)), record)
        record.projections?[0].ignored = true
        XCTAssertNil(ScanFile(record).projections)
    }

    /// Räume aus der Zeit vor den Vorsprüngen müssen lesbar bleiben.
    func testReadsOlderRecords() throws {
        var old = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(ScanRecord(name: "Alt", raw: .example))) as? [String: Any])
        old["projections"] = nil
        XCTAssertNil(try JSONDecoder().decode(ScanRecord.self, from: JSONSerialization.data(withJSONObject: old)).projections)
    }

    func testReadsItsOwnPly() throws {
        var cloud = PointCloud()
        for i in 0..<100 { for _ in 0..<3 { cloud.add(SIMD3(Float(i) * 0.02, 1, -0.5)) } }
        let read = try XCTUnwrap(PointCloud.read(ply: cloud.ply()))
        XCTAssertEqual(Set(read.map(\.position)), Set(cloud.points.map(\.position)))
        XCTAssertNil(PointCloud.read(ply: Data("ply\n".utf8)))
        XCTAssertNil(PointCloud.read(ply: cloud.ply().dropLast()))
    }

    /// Eigener Scan: SCAN=<Pfad ohne Endung> swift test --filter testOwnScan
    /// Mit ZIEL=<Datei> entsteht zusätzlich die Datei für den Raumplaner.
    func testOwnScan() throws {
        guard let path = ProcessInfo.processInfo.environment["SCAN"] else { throw XCTSkip("Kein eigener Scan angegeben.") }
        let raw = try JSONDecoder().decode(RawScan.self, from: Data(contentsOf: URL(filePath: path + ".rohdaten.json")))
        let points = try XCTUnwrap(PointCloud.read(ply: Data(contentsOf: URL(filePath: path + ".ply")))), start = Date()
        let found = try Projection.find(in: points, scan: raw)
        print("Wände \(try ScannedPlan(raw).corners.wallLengths.map { decimal($0, digits: 3) }), \(decimal(Date().timeIntervalSince(start), digits: 2)) s")
        for p in found { print("VORSPRUNG Wand \(p.wall + 1) \(p.scanned) links \(p.flushLeft) rechts \(p.flushRight)") }
        let survey = try Survey(points: points, raw: raw, aligned: PointCloud.isAligned(ply: Data(contentsOf: URL(filePath: path + ".ply"))))
        print("PUNKTWOLKE \(survey.plan.corners.wallLengths.map { decimal($0, digits: 3) }), Höhe \(decimal(survey.plan.height, digits: 3)), ± \(survey.plan.sigma!.map { decimal($0 * 200, digits: 1) }) cm")
        for w in survey.walls { print("PUNKTWOLKE \(w)") }
        for n in survey.plan.notes { print("HINWEIS \(n)") }
        if let target = ProcessInfo.processInfo.environment["ZIEL"] {
            var record = try ScanRecord(name: URL(filePath: path).lastPathComponent, raw: raw)
            record.projections = found
            record.survey = survey
            try ScanFile(record).data.write(to: URL(filePath: target))
        }
    }
}

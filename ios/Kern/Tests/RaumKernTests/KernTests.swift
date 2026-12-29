import XCTest
@testable import RaumKern

final class KernTests: XCTestCase {
    /// Wände eines Umrisses als Scan, jede einzeln und in beliebiger Richtung wie bei RoomPlan.
    private func scan(_ corners: [Vec], height: Double = 2.5, extra: [RawScan.Surface] = []) -> RawScan {
        RawScan(surfaces: corners.indices.map { i in
            let a = corners[i], b = corners.at(i + 1)
            return .init(kind: .wall, center: (a + b) * 0.5, elevation: height / 2, direction: i % 2 == 0 ? b - a : a - b, width: (b - a).length, height: height)
        }.shuffled() + extra)
    }
    private func rectangle(_ w: Double, _ h: Double) -> [Vec] { [Vec(0, 0), Vec(0, h), Vec(w, h), Vec(w, 0)] }

    // MARK: Umriss

    func testOutlineOfTiltedRoom() throws {
        let plan = try ScannedPlan(scan(rectangle(5, 4).map { $0.rotated(0.3) + Vec(7, -2) }))
        XCTAssertEqual(plan.corners.count, 4)
        XCTAssertLessThan(plan.corners.signedArea, 0)
        XCTAssertEqual(plan.corners[0].length, 0, accuracy: 1e-6)
        XCTAssertEqual(plan.corners.wallLengths.sorted()[3], 5, accuracy: 1e-6)
        XCTAssertEqual(plan.height, 2.5, accuracy: 1e-6)
        XCTAssertTrue(plan.notes.isEmpty)
    }

    func testMergesSplitWallAndIgnoresPillar() throws {
        let split = [Vec(0, 0), Vec(0, 4), Vec(2, 4.004), Vec(5, 4), Vec(5, 0)]
        let pillar = [Vec(2, 2), Vec(2, 2.3), Vec(2.3, 2.3), Vec(2.3, 2)]
        let plan = try ScannedPlan(RawScan(surfaces: scan(split).surfaces + scan(pillar).surfaces))
        XCTAssertEqual(plan.corners.count, 4)
        XCTAssertEqual(plan.notes.count, 1)
    }

    func testClosesGap() throws {
        var raw = scan(rectangle(5, 4))
        raw.surfaces.removeAll { abs($0.center.x - 5) < 0.01 }
        let plan = try ScannedPlan(raw)
        XCTAssertEqual(abs(plan.corners.signedArea), 20, accuracy: 1e-6)
        XCTAssertEqual(plan.notes.count, 1)
    }

    func testKeepsSmallStep() throws {
        let step = [Vec(0, 0), Vec(0, 4), Vec(2, 4), Vec(2, 3.88), Vec(5, 3.88), Vec(5, 0)]
        XCTAssertEqual(try ScannedPlan(scan(step)).corners.count, 6)
    }

    func testRejectsTooFewWalls() {
        XCTAssertThrowsError(try ScannedPlan(RawScan(surfaces: Array(scan(rectangle(5, 4)).surfaces.prefix(2)))))
    }

    // MARK: Öffnungen

    func testOpeningOffsetCountsFromLeftSeenFromInside() throws {
        // Nordwand, von innen gesehen liegt Westen links.
        let window = RawScan.Surface(kind: .window, center: Vec(1.5, 4.02), elevation: 1.5, direction: Vec(-1, 0), width: 1, height: 1.2)
        let o = try XCTUnwrap(try ScannedPlan(scan(rectangle(5, 4), extra: [window])).openings.first)
        XCTAssertEqual(o.wall, 1)
        XCTAssertEqual(o.offset, 1, accuracy: 1e-6)
        XCTAssertEqual(o.sill, 0.9, accuracy: 1e-6)
    }

    func testDropsPassageBehindDoor() throws {
        XCTAssertEqual(try ScannedPlan(.example).openings.map(\.kind), [.window, .window, .door])
    }

    // MARK: Ausgleichsrechnung

    func testTwoLaserValuesFixRectangle() throws {
        // Der Scan ist verzogen, gemessen werden nur zwei Wände.
        let plan = try ScannedPlan(scan([Vec(0, 0), Vec(0.03, 3.95), Vec(4.96, 3.98), Vec(4.9, 0.02)]))
        let free = AdjustedPlan(plan, Measurements())
        XCTAssertNotNil(free.nextWall(Measurements()))
        let m = Measurements(walls: [0: 4.012, 1: 5.003]), a = AdjustedPlan(plan, m)
        for (got, want) in zip(a.corners.wallLengths, [4.012, 5.003, 4.012, 5.003]) { XCTAssertEqual(got, want, accuracy: 0.002) }
        XCTAssertTrue(a.square)
        XCTAssertTrue(a.uncertainty.allSatisfy { $0 < AdjustedPlan.goal })
        XCTAssertNil(a.nextWall(m))
        XCTAssertEqual(a.warnings, [])
    }

    func testCrookedRoomFollowsLaser() throws {
        // Altbau: gegenüberliegende Wände sind 4 cm verschieden lang.
        let truth = [Vec(0, 0), Vec(0, 4), Vec(5, 4.02), Vec(5.04, 0)], d = truth.wallLengths
        let plan = try ScannedPlan(scan(rectangle(4.95, 3.97)))
        let a = AdjustedPlan(plan, Measurements(walls: [0: d[0], 1: d[1], 2: d[2], 3: d[3]], diagonal: .init(from: 0, to: 2, length: (truth[2] - truth[0]).length)))
        XCTAssertFalse(a.square)
        for (got, want) in zip(a.corners.wallLengths, d) { XCTAssertEqual(got, want, accuracy: 0.004) }
        XCTAssertEqual((a.corners[1] - a.corners[3]).length, (truth[1] - truth[3]).length, accuracy: 0.015)
        XCTAssertEqual(a.warnings, [])
    }

    func testWarnsAboutTypo() throws {
        let plan = try ScannedPlan(scan(rectangle(5, 4)))
        XCTAssertFalse(AdjustedPlan(plan, Measurements(walls: [0: 4.5])).warnings.isEmpty)
        XCTAssertFalse(AdjustedPlan(plan, Measurements(walls: [0: 4.0, 2: 4.12])).warnings.isEmpty)
    }

    func testRecoversTruthOfExample() throws {
        let plan = try ScannedPlan(.example), truth = [4.2, 3.1, 1.5, 1.9, 2.7, 5.0]
        XCTAssertEqual(plan.corners.count, 6)
        var m = Measurements()
        // Immer die Wand messen, die die App vorschlägt.
        while let next = AdjustedPlan(plan, m).nextWall(m) { m.walls[next] = truth[next] }
        XCTAssertLessThanOrEqual(m.walls.count, 4)
        for (got, want) in zip(AdjustedPlan(plan, m).corners.wallLengths, truth) { XCTAssertEqual(got, want, accuracy: 0.006) }
    }

    func testOpeningsFollowLaser() throws {
        let window = RawScan.Surface(kind: .window, center: Vec(2.5, 4), elevation: 1.5, direction: Vec(1, 0), width: 1, height: 1.2)
        let plan = try ScannedPlan(scan(rectangle(5, 4), extra: [window]))
        XCTAssertEqual(AdjustedPlan(plan, Measurements(walls: [1: 5.1])).openings[0].offset, 2.05, accuracy: 0.002)
        let a = AdjustedPlan(plan, Measurements(openings: [0: .init(offset: 1.8, width: 1.2)]))
        XCTAssertEqual(a.openings[0].offset, 1.8)
        XCTAssertEqual(a.openings[0].width, 1.2)
        XCTAssertFalse(AdjustedPlan(plan, Measurements(openings: [0: .init(offset: 4.5)])).warnings.isEmpty)
    }

    func testControlDiagonalStaysInside() {
        let l = [Vec(0, 0), Vec(0, 4.2), Vec(3.1, 4.2), Vec(3.1, 2.7), Vec(5, 2.7), Vec(5, 0)]
        let d = l.controlDiagonal!
        XCTAssertEqual((l[d.from] - l[d.to]).length, Vec(5, 4.2).length, accuracy: 1e-9)
        // Knapp an der einspringenden Ecke vorbei geht es nicht mehr.
        let deep = [Vec(0, 0), Vec(0, 4.2), Vec(1, 4.2), Vec(1, 1), Vec(5, 1), Vec(5, 0)], e = deep.controlDiagonal!
        XCTAssertEqual((deep[e.from] - deep[e.to]).length, Vec(5, 1).length, accuracy: 1e-9)
    }

    // MARK: Datei

    /// Dieselbe Datei prüft "bun test" gegen den Import des Raumplaners.
    func testSharedExampleFile() throws {
        var record = try ScanRecord(name: "Beispielraum", raw: .example)
        record.measurements.walls = [0: 4.2, 1: 3.1, 5: 5.0]
        record.measurements.height = 2.5
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appending(path: "../../../../tests/beispiel.raumscan.json").standardizedFileURL
        let fresh = ScanFile(record)
        if ProcessInfo.processInfo.environment["BEISPIEL_SCHREIBEN"] != nil { try fresh.data.write(to: url) }
        XCTAssertEqual(try JSONDecoder().decode(ScanFile.self, from: Data(contentsOf: url)), fresh)
    }

    func testRecordSurvivesStorage() throws {
        var record = try ScanRecord(name: "Bad", raw: .example)
        record.measurements = Measurements(walls: [2: 1.5], openings: [1: .init(width: 1.1)])
        XCTAssertEqual(try JSONDecoder().decode(ScanRecord.self, from: JSONEncoder().encode(record)), record)
    }

    func testFileNameIsSafe() throws {
        XCTAssertEqual(ScanFile(try ScanRecord(name: "Bad/WC", raw: .example)).fileName, "Bad-WC.raumscan.json")
    }
}

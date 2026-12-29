import simd
import XCTest
@testable import RaumKern

final class SurveyTests: XCTestCase {
    private typealias Point = PointCloud.Point

    /// Wahrer Raum, schräg im Koordinatensystem, und was RoomPlan daraus macht.
    private let truth = [Vec(0, 0), Vec(0, 3), Vec(4, 3), Vec(4, 0)].map { $0.rotated(0.35) + Vec(2, -1) }
    private var roomPlan: RawScan {
        let off = [Vec(0.03, 0.02), Vec(-0.02, 0.03), Vec(0.04, -0.01), Vec(-0.03, -0.03)], seen = zip(truth, off).map { $0 + $1 }
        return RawScan(surfaces: seen.indices.map { i in
            let a = seen[i], b = seen.at(i + 1)
            return .init(kind: .wall, center: (a + b) * 0.5, elevation: 1.25, direction: b - a, width: (b - a).length, height: 2.5)
        })
    }

    /// Wände, Boden und Decke mit Rauschen. depth: Lage der Wandfläche je Wand, Stelle und Höhe, in den Raum positiv.
    private func room(ceiling: (Vec) -> Double = { _ in 2.5 }, depth: (Int, Double, Double) -> [Double] = { _, _, _ in [0] }) -> [Point] {
        var random = SimulatedScan.Random(s: 3), out: [Point] = []
        func add(_ v: Vec, _ z: Double) { out.append(Point(position: SIMD3(Float(v.x), Float(v.y), Float(z)), hits: 5)) }
        for i in truth.indices {
            let a = truth[i], d = truth.at(i + 1) - a, u = d.unit, inward = Vec(u.y, -u.x)
            for s in stride(from: 0.01, to: d.length, by: 0.02) { for z in stride(from: 0.01, to: 2.5, by: 0.02) {
                for n in depth(i, s, z) { add(a + u * s + inward * (n + 0.005 * random.normal()), z) }
            } }
        }
        for x in stride(from: 0.02, to: 4, by: 0.03) { for y in stride(from: 0.02, to: 3, by: 0.03) {
            let p = Vec(x, y), q = p.rotated(0.35) + Vec(2, -1)
            add(q, 0.004 * random.normal())
            add(q, ceiling(p) + 0.004 * random.normal())
        } }
        return out
    }

    func testCloudCorrectsRoomPlan() throws {
        let rough = try ScannedPlan(roomPlan), survey = try Survey(points: room(), raw: roomPlan, aligned: true)
        XCTAssertGreaterThan(zip(rough.corners.wallLengths, truth.wallLengths).map { abs($0 - $1) }.max()!, 0.03)
        for (a, b) in zip(survey.plan.corners.wallLengths, truth.wallLengths) { XCTAssertEqual(a, b, accuracy: 0.002) }
        XCTAssertEqual(survey.plan.height, 2.5, accuracy: 0.003)
        XCTAssertTrue(survey.walls.allSatisfy { $0.found && $0.split == nil })
        XCTAssertTrue(survey.plan.notes.isEmpty, "\(survey.plan.notes)")
        // Genauer als die bisherige Schätzung, aber ohne Laser nicht als genau ausgegeben.
        let adjusted = AdjustedPlan(survey.plan, Measurements())
        XCTAssertLessThan(adjusted.uncertainty.max()!, AdjustedPlan(rough, Measurements()).uncertainty.min()!)
        XCTAssertNotNil(adjusted.nextWall(Measurements()))
    }

    func testMarksDoubledWall() throws {
        let points = room(depth: { i, s, z in i == 1 && s < 2.5 ? [0, 0.03] : [0] })
        let survey = try Survey(points: points, raw: roomPlan, aligned: true)
        XCTAssertEqual(survey.walls.map { $0.split != nil }, [false, true, false, false])
        XCTAssertEqual(survey.walls[1].split ?? 0, 0.03, accuracy: 0.004)
        var record = try ScanRecord(name: "Doppelt", raw: roomPlan)
        record.survey = survey
        XCTAssertEqual(record.notes.count, 1)
        XCTAssertTrue(record.notes[0].contains("Miss Wand 1 oder 3"), record.notes[0])
        XCTAssertEqual(try JSONDecoder().decode(ScanRecord.self, from: JSONEncoder().encode(record)), record)
        // Die Nachbarwände werden dadurch unsicher, sie werden als Nächstes nachgemessen.
        let next = try XCTUnwrap(AdjustedPlan(survey.plan, Measurements()).nextWall(Measurements()))
        XCTAssertTrue([0, 2].contains(next))
        record.measurements.walls[next] = 3
        XCTAssertTrue(record.notes.isEmpty)
    }

    func testTilesAreNotADoubledWall() throws {
        let points = room(depth: { _, _, z in [z < 1.6 ? 0.015 : 0] })
        let survey = try Survey(points: points, raw: roomPlan, aligned: true)
        XCTAssertTrue(survey.walls.allSatisfy { $0.split == nil })
        XCTAssertEqual(survey.plan.notes.count, 1)
        XCTAssertTrue(survey.plan.notes[0].contains("1,6\u{a0}m") && survey.plan.notes[0].contains("1,5\u{a0}cm"), survey.plan.notes[0])
        // Es gilt das Maß zwischen den Fliesen.
        XCTAssertEqual(survey.plan.corners.wallLengths[1], 3.97, accuracy: 0.003)
    }

    func testIgnoresCabinetAndFindsSlopedCeiling() throws {
        let points = room(ceiling: { 2.45 + $0.y * 0.04 }) { i, s, z in i == 0 && s < 1 && z < 2 ? [0.07] : [0] }
        let survey = try Survey(points: points, raw: roomPlan, aligned: true)
        for (a, b) in zip(survey.plan.corners.wallLengths, truth.wallLengths) { XCTAssertEqual(a, b, accuracy: 0.004) }
        XCTAssertEqual(survey.plan.notes.count, 1)
        XCTAssertTrue(survey.plan.notes[0].contains("2,45 m") && survey.plan.notes[0].contains("2,57 m"), survey.plan.notes[0])
    }

    func testWithoutPointsRoomPlanStays() throws {
        let survey = try Survey(points: [], raw: roomPlan, aligned: true), rough = try ScannedPlan(roomPlan)
        for (a, b) in zip(survey.plan.corners, rough.corners) { XCTAssertEqual((a - b).length, 0, accuracy: 1e-6) }
        XCTAssertEqual(survey.plan.openings, rough.openings)
        XCTAssertTrue(survey.walls.allSatisfy { !$0.found })
    }

    func testOpeningsKeepTheirPlace() throws {
        var raw = roomPlan
        let wall = raw.surfaces[1]
        raw.surfaces.append(.init(kind: .window, center: wall.center + wall.direction.unit * 0.5, elevation: 1.5, direction: wall.direction, width: 1, height: 1))
        let o = try XCTUnwrap(Survey(points: room(), raw: raw, aligned: true).plan.openings.first)
        // Die Mitte liegt 2,5 m vom linken Ende entfernt, gemessen an der wahren Ecke, der Scan von RoomPlan irrt um gut 1 cm.
        XCTAssertEqual(o.offset + o.width / 2, 2.5, accuracy: 0.02)
    }

    func testCloudFileKnowsWhetherItIsAligned() throws {
        XCTAssertTrue(PointCloud.isAligned(ply: PointCloud.example.ply(note: Alignment.mark)))
        XCTAssertFalse(PointCloud.isAligned(ply: PointCloud.example.ply()))
        XCTAssertEqual(PointCloud.read(ply: PointCloud.example.ply(note: Alignment.mark))?.count, PointCloud.example.count)
    }
}

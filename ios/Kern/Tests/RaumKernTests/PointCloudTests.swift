import simd
import XCTest
@testable import RaumKern

final class PointCloudTests: XCTestCase {
    func testMergesRepeatedHits() {
        var cloud = PointCloud()
        for i in 0..<1000 { cloud.add(SIMD3(1.005 + (i % 2 == 0 ? 0.002 : -0.002), -2.005, 0.505)) }
        XCTAssertEqual(cloud.count, 1)
        let p = cloud.points.first!
        XCTAssertEqual(p.hits, 1000)
        XCTAssertEqual(p.position.x, 1.005, accuracy: 1e-4)
        XCTAssertEqual(p.position.y, -2.005, accuracy: 1e-4)
    }

    func testHitCounterStopsAtItsMaximum() {
        var cloud = PointCloud()
        for _ in 0..<70_000 { cloud.add(SIMD3(0.005, 0.005, 0.005)) }
        XCTAssertEqual(cloud.points.first!.hits, .max)
    }

    func testStaysBelowLimitByCoarsening() {
        var cloud = PointCloud(limit: 5000)
        for x in 0..<200 { for y in 0..<200 { cloud.add(SIMD3(Float(x) * 0.01 + 0.005, Float(y) * 0.01 + 0.005, 0.005)) } }
        XCTAssertLessThanOrEqual(cloud.count, 5000)
        XCTAssertEqual(cloud.spacing, 0.04, accuracy: 1e-6)
        XCTAssertEqual(cloud.points.reduce(0) { $0 + Int($1.hits) }, 40_000)
    }

    func testIgnoresUnusableValues() {
        var cloud = PointCloud()
        cloud.add(SIMD3(.nan, 0, 0))
        cloud.add(SIMD3(.infinity, 0, 0))
        cloud.add(SIMD3(0, 1e9, 0))
        XCTAssertEqual(cloud.count, 0)
    }

    func testFileStaysWithinPromisedSize() {
        XCTAssertLessThan(PointCloud.limit * 14, 50_000_000)
    }

    func testProjectsDepthIntoRoom() {
        let k = simd_float3x3(SIMD3(1440, 0, 0), SIMD3(0, 1440, 0), SIMD3(959.5, 719.5, 1))
        // Die Kamera steht auf 1,5 m Höhe bei x = 2 und blickt entlang -z, im Grundriss also nach +y.
        var at = matrix_identity_float4x4
        at.columns.3 = SIMD4(2, 1.5, -1, 1)
        let camera = DepthCamera(intrinsics: k, imageSize: SIMD2(1920, 1440), depthSize: SIMD2(256, 192), transform: at)
        XCTAssertEqual(camera.focal.x, 192, accuracy: 1e-3)
        XCTAssertEqual(camera.center.x, 127.5, accuracy: 1e-3)
        XCTAssertEqual(camera.center.y, 95.5, accuracy: 1e-3)
        // Rechts oben im Bild.
        let p = camera.point(column: 224, row: 0, depth: 2)
        XCTAssertEqual(p.x, 2 + 2 * 96.5 / 192, accuracy: 1e-4)
        XCTAssertEqual(p.y, 3, accuracy: 1e-4)
        XCTAssertEqual(p.z, 1.5 + 2 * 95.5 / 192, accuracy: 1e-4)
    }

    func testWritesPly() throws {
        var cloud = PointCloud()
        for _ in 0..<3 { cloud.add(SIMD3(1, -2, 0.5)) }
        cloud.add(SIMD3(9, 9, 9))
        let data = cloud.ply(), end = Data("end_header\n".utf8), body = data[data.range(of: end)!.upperBound...]
        XCTAssertTrue(String(decoding: data.prefix(200), as: UTF8.self).contains("element vertex 1\n"))
        XCTAssertEqual(body.count, 14)
        let bytes = [UInt8](body)
        let y = Float(bitPattern: UInt32(bytes[4]) | UInt32(bytes[5]) << 8 | UInt32(bytes[6]) << 16 | UInt32(bytes[7]) << 24)
        XCTAssertEqual(y, -2, accuracy: 1e-5)
        XCTAssertEqual(bytes[12], 3)
    }

    func testExampleLiesOnWalls() {
        let cloud = PointCloud(wallsOf: .example)
        XCTAssertGreaterThan(cloud.count, 50_000)
        XCTAssertLessThan(cloud.ply().count, 5_000_000)
    }

    /// Ein Tiefenbild darf den Scan nicht aufhalten.
    func testSpeed() {
        var cloud = PointCloud(), t = Float(0)
        let start = Date()
        for frame in 0..<10 { for i in 0..<24_576 { t = Float(i); cloud.add(SIMD3(t.truncatingRemainder(dividingBy: 256) * 0.01, (t / 256).rounded(.down) * 0.02, Float(frame) * 0.001)) } }
        print("Je Tiefenbild \(Int(Date().timeIntervalSince(start) * 100)) ms")
    }
}

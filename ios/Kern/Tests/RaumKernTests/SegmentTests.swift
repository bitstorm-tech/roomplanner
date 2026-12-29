import simd
import XCTest
@testable import RaumKern

/// Simulierter Gang durch einen rechteckigen Raum mit Kasten, bei dem sich das iPhone mit seiner Lage verschätzt.
struct SimulatedScan {
    let size: SIMD3<Double>, seed: UInt64
    /// Kasten in der Ecke, damit nicht alles aus sechs Ebenen besteht.
    var box = SIMD3(0.7, 0.21, 1.2)
    /// Drift je Sekunde Gehen und Rauschen einer Messung.
    var walk = 0.006, turn = 0.002, jump = 0.02, noise = 0.006
    var seconds = 45.0

    struct Random: RandomNumberGenerator {
        var s: UInt64
        mutating func next() -> UInt64 { s &+= 0x9E3779B97F4A7C15; var z = s; z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9; z = (z ^ (z >> 27)) &* 0x94D049BB133111EB; return z ^ (z >> 31) }
        mutating func normal() -> Double { sqrt(-2 * log(Double.random(in: 1e-12..<1, using: &self))) * cos(2 * .pi * Double.random(in: 0..<1, using: &self)) }
    }

    func distance(_ o: SIMD3<Double>, _ d: SIMD3<Double>) -> Double {
        var t = Double.infinity
        for i in 0..<3 where abs(d[i]) > 1e-9 { t = min(t, ((d[i] > 0 ? size[i] : 0) - o[i]) / d[i]) }
        var near = 0.0, far = Double.infinity
        for i in 0..<3 {
            let a = -o[i] / d[i], b = (box[i] - o[i]) / d[i]
            near = max(near, min(a, b)); far = min(far, max(a, b))
        }
        return near < far && near > 0 ? min(t, near) : t
    }

    /// Dieselben Bilder einmal in Abschnitten, einmal wie bisher in einer Wolke.
    func run() -> (segments: SegmentedCloud, plain: PointCloud) {
        var random = Random(s: seed), segments = SegmentedCloud(), plain = PointCloud()
        var offset = SIMD3<Double>.zero, yaw = 0.0
        let step = 0.2, jumpAt = Double.random(in: 0.3..<0.7, using: &random) * seconds
        var jumped = false
        for time in stride(from: 0.0, to: seconds, by: step) {
            // Einmal ringsum mit Blick zur Wand, dabei auf und ab schwenken.
            let a = 2.3 * .pi * time / seconds, reach = SIMD2(size.x, size.y) * 0.18
            let at = SIMD3(size.x / 2 - cos(a) * reach.x, size.y / 2 - sin(a) * reach.y, 1.45 + 0.1 * sin(time))
            let look = a + 0.5 * sin(time * 0.9), tilt = 0.55 * sin(time * 0.7) - 0.15
            let forward = SIMD3(cos(look) * cos(tilt), sin(look) * cos(tilt), sin(tilt)), right = simd_normalize(simd_cross(forward, SIMD3(0, 0, 1))), up = simd_cross(right, forward)
            offset += SIMD3(random.normal(), random.normal(), random.normal() * 0.4) * walk * sqrt(step)
            yaw += random.normal() * turn * sqrt(step)
            // ARKit rückt seine Lage manchmal ruckartig zurecht.
            if time > jumpAt, !jumped { jumped = true; offset += SIMD3(random.normal(), random.normal(), 0) * jump }
            let drift = simd_double3x3(simd_quatd(angle: yaw, axis: SIMD3(0, 0, 1)))
            func seen(_ p: SIMD3<Double>) -> SIMD3<Double> { drift * p + offset }
            func arkit(_ v: SIMD3<Double>, _ w: Float) -> SIMD4<Float> { SIMD4(Float(v.x), Float(v.z), Float(-v.y), w) }
            let transform = simd_float4x4(arkit(drift * right, 0), arkit(drift * up, 0), arkit(drift * -forward, 0), arkit(seen(at), 1))
            let camera = DepthCamera(intrinsics: simd_float3x3(diagonal: SIMD3(210, 210, 1)), imageSize: SIMD2(256, 192), depthSize: SIMD2(256, 192), transform: transform)
            segments.begin(time: time, camera: camera)
            // Fehler, die ein ganzes Tiefenbild gemeinsam hat.
            let bias = 1 + 0.002 * random.normal()
            for row in stride(from: Int.random(in: 0..<3, using: &random), to: 192, by: 3) { for column in stride(from: Int.random(in: 0..<3, using: &random), to: 256, by: 3) {
                let ray = forward + right * ((Double(column) - 128) / 210) - up * ((Double(row) - 96) / 210)
                let depth = distance(at, ray)
                guard depth < 5 else { continue }
                let p = seen(at + ray * (depth * bias + noise * random.normal())), q = SIMD3<Float>(p)
                // Zweimal, denn einzelne Treffer gelten als Messfehler.
                segments.add(q); segments.add(q); plain.add(q); plain.add(q)
            } }
        }
        return (segments, plain)
    }
}

final class SegmentTests: XCTestCase {
    /// Abstand gegenüberliegender Wände ohne RoomPlan: Lage der dichtesten Schicht.
    private func span(_ points: [PointCloud.Point], _ axis: Int, _ far: Double) -> Double {
        func layer(_ near: Double) -> Double {
            let v = points.map { Double($0.position[axis]) }.filter { abs($0 - near) < 0.12 }
            var bins = [Int](repeating: 0, count: 61)
            for x in v { bins[Int((x - near + 0.12) / 0.004)] += 1 }
            let top = near - 0.12 + (Double(bins.indices.max { bins[$0] < bins[$1] }!) + 0.5) * 0.004
            let core = v.filter { abs($0 - top) < 0.01 }
            return core.reduce(0, +) / Double(core.count)
        }
        return layer(far) - layer(0)
    }

    func testAlignmentRemovesDrift() {
        var scan = SimulatedScan(size: SIMD3(2.4, 3.1, 2.4), seed: 5)
        scan.seconds = 24
        var (segments, _) = scan.run()
        let (_, alignment, _) = segments.merged()
        XCTAssertGreaterThan(alignment.moves.count, 5)
        XCTAssertGreaterThan(alignment.before, 0.004)
        XCTAssertLessThan(alignment.after, alignment.before * 0.7)
    }

    /// Viele simulierte Räume: VERGLEICH=20 swift test -c release -Xswiftc -enable-testing --filter testManyRooms
    func testManyRooms() throws {
        guard let text = ProcessInfo.processInfo.environment["VERGLEICH"], let count = Int(text) else { throw XCTSkip("Nur auf Wunsch") }
        // Fehler der Wandlängen aus Survey und die Unsicherheit, die die App dafür angibt.
        var claims = [[(miss: Double, sigma: Double, aligned: Bool)]](repeating: [], count: count)
        var rows = [(plain: [Double], better: [Double])](repeating: ([], []), count: count)
        let lock = NSLock()
        DispatchQueue.concurrentPerform(iterations: count) { i in
            let size = i % 2 == 0 ? SIMD3(1.1, 1.4, 2.2) : SIMD3(3.6, 4.4, 2.5)
            var scan = SimulatedScan(size: size, seed: UInt64(i + 1))
            scan.seconds = i % 2 == 0 ? 30 : 60
            if let v = ProcessInfo.processInfo.environment["DRIFT"].flatMap(Double.init) { scan.walk *= v; scan.turn *= v; scan.jump *= v }
            if let v = ProcessInfo.processInfo.environment["SPRUNG"].flatMap(Double.init) { scan.jump *= v }
            var (segments, plain) = scan.run()
            let t = Date(), (cloud, alignment, _) = segments.merged(), took = Date().timeIntervalSince(t)
            let a = Array(plain.points.filter { $0.hits >= 2 }), b = Array(cloud.points)
            let was = [0, 1].map { (span(a, $0, size[$0]) - size[$0]) * 1000 }, now = [0, 1].map { (span(b, $0, size[$0]) - size[$0]) * 1000 }
            var random = SimulatedScan.Random(s: UInt64(1000 + i))
            let truth = [Vec(0, 0), Vec(0, size.y), Vec(size.x, size.y), Vec(size.x, 0)], seen = truth.map { $0 + Vec(0.015 * random.normal(), 0.015 * random.normal()) }
            let raw = RawScan(surfaces: seen.indices.map { k in
                let p = seen[k], q = seen.at(k + 1)
                return .init(kind: .wall, center: (p + q) * 0.5, elevation: size.z / 2, direction: q - p, width: (q - p).length, height: size.z)
            })
            var claim: [(Double, Double, Bool)] = []
            for (points, aligned) in [(a, false), (b, true)] {
                guard let plan = try? Survey(points: points, raw: raw, aligned: aligned).plan else { continue }
                for k in 0..<4 { claim.append((plan.corners.wallLengths[k] - truth.wallLengths[k], plan.sigma![k], aligned)) }
            }
            lock.withLock {
                claims[i] = claim
                rows[i] = (was, now)
                print("VERGLEICH", i, alignment.moves.count, "Abschnitte, Fehler vorher", was.map { Int($0.rounded()) }, "nachher", now.map { Int($0.rounded()) }, "mm, Streuung", Int(alignment.before * 1e4), "->", Int(alignment.after * 1e4), "/10 mm, Drift", Int(alignment.drift * 1000), "mm,", String(format: "%.1f s", took))
            }
        }
        for aligned in [false, true] { for k in 0...1 {
            let part = claims.enumerated().filter { $0.offset % 2 == k }.flatMap(\.element).filter { $0.aligned == aligned }, n = Double(part.count)
            let miss = sqrt(part.reduce(0) { $0 + $1.miss * $1.miss } / n) * 1000, sigma = sqrt(part.reduce(0) { $0 + $1.sigma * $1.sigma } / n) * 1000
            let covered = part.filter { abs($0.miss) < 2 * $0.sigma }.count * 100 / part.count
            print("VERGLEICH Survey", aligned ? "ausgerichtet" : "roh", k == 0 ? "klein" : "groß", String(format: "Fehler %.1f mm, angegeben %.1f mm,", miss, sigma), covered, "% innerhalb der Angabe")
        } }
        for k in 0...1 {
            func rms(_ v: [Double]) -> Double { sqrt(v.reduce(0) { $0 + $1 * $1 } / Double(v.count)) }
            let part = rows.enumerated().filter { $0.offset % 2 == k }.map(\.element)
            print("VERGLEICH", k == 0 ? "kleiner Raum" : "großer Raum", "mittlerer Fehler vorher", String(format: "%.1f", rms(part.flatMap(\.plain))), "nachher", String(format: "%.1f mm", rms(part.flatMap(\.better))))
        }
    }
}

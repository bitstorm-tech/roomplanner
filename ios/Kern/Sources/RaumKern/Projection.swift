import Foundation

/// Vorsprung vor einer Wand, der nicht bis zur Decke reicht, z. B. eine Vorwand mit Spülkasten. RoomPlan kennt so etwas nicht.
struct Projection: Codable, Equatable {
    struct Size: Codable, Equatable {
        /// Abstand der linken Kante vom linken Wandende, von innen gesehen.
        var offset, width: Double
        /// Tiefe ab der Wand und Höhe über dem Boden.
        var depth, height: Double
    }
    struct Laser: Codable, Equatable { var offset, width, depth, height: Double? }

    /// Index der Wand wie bei den Öffnungen.
    var wall: Int
    var scanned: Size
    /// Stößt an die Nachbarwand.
    var flushLeft, flushRight: Bool
    var laser = Laser()
    /// Vom Menschen abgewählt, etwa weil es ein Möbel ist.
    var ignored = false

    /// Maße für eine Wand, deren Länge sich durch Lasermaße geändert haben kann.
    func size(wallLength: Double) -> Size {
        var s = scanned
        s.width = min(wallLength, flushLeft && flushRight ? wallLength : laser.width ?? s.width)
        s.offset = flushLeft ? 0 : flushRight ? wallLength - s.width : min(laser.offset ?? s.offset, wallLength - s.width)
        s.offset = max(0, s.offset)
        s.depth = laser.depth ?? s.depth
        s.height = laser.height ?? s.height
        return s
    }
}

extension Projection {
    /// Sucht waagerechte Flächen, die an eine Wand anschließen und unter deren Vorderkante eine senkrechte Fläche steht.
    ///
    /// Ein Scan verschiebt sich unterwegs um ein bis drei Zentimeter gegen sich selbst. Jedes Maß bezieht sich deshalb auf
    /// Wand und Boden direkt daneben, denn die waren gleichzeitig im Bild.
    static func find(in points: [PointCloud.Point], scan: RawScan) throws -> [Projection] {
        let corners = try scan.corners, floor = try scan.floor, ceiling = median(try scan.walls.map { $0.elevation + $0.height / 2 }) - floor
        return corners.indices.flatMap { i -> [Projection] in
            let a = corners[i], d = corners.at(i + 1) - a
            guard d.length > 0.25 else { return [] }
            return WallView(points, start: a, direction: d.unit, length: d.length, floor: floor, ceiling: ceiling).projections(wall: i)
        }
    }
}

/// Die Punkte vor einer Wand in deren Koordinaten: s entlang der Wand, n in den Raum, z über dem Boden.
private struct WallView {
    struct Sample { var s, n, z, weight: Double }

    static let cell = 0.02, reach = 0.7
    let length: Double, ceiling: Double
    var samples: [Sample] = []
    /// Gewicht je Würfel von 2 cm.
    private var grid: [Float]
    private let ns: Int, nn: Int, nz: Int

    init(_ points: [PointCloud.Point], start: Vec, direction u: Vec, length: Double, floor: Double, ceiling: Double) {
        self.length = length
        self.ceiling = ceiling
        ns = Int(length / Self.cell) + 1
        nn = Int(Self.reach / Self.cell)
        nz = Int(ceiling / Self.cell) + 1
        grid = [Float](repeating: 0, count: ns * nn * nz)
        let inward = Vec(u.y, -u.x)
        for p in points {
            let q = Vec(Double(p.position.x), Double(p.position.y)) - start, s = q.dot(u), n = q.dot(inward), z = Double(p.position.z) - floor
            guard s > -0.1, s < length + 0.1, n > -0.08, n < Self.reach + 0.5, z > -0.1, z < ceiling else { continue }
            // Lange angestarrte Stellen sollen nicht alles andere überstimmen.
            let w = Double(min(p.hits, 50))
            samples.append(Sample(s: s, n: n, z: z, weight: w))
            if s >= 0, s < length, n >= 0, n < Self.reach, z >= 0 { grid[index(Int(s / Self.cell), min(nn - 1, Int(n / Self.cell)), Int(z / Self.cell))] += Float(w) }
        }
    }

    private func index(_ s: Int, _ n: Int, _ z: Int) -> Int { (s * nn + n) * nz + z }

    private func weight(_ s: Int, _ n: Int, _ z: ClosedRange<Int>) -> Float {
        let r = z.clamped(to: 0...(nz - 1))
        return r.reduce(0) { $0 + grid[index(s, n, $1)] }
    }

    func projections(wall: Int) -> [Projection] {
        // Waagerecht ist eine Stelle, wenn dicht darüber und darunter nichts ist.
        var tops = [[Int]](repeating: [], count: nz)
        for s in 0..<ns {
            for n in 0..<nn {
                for z in Int(0.15 / Self.cell)..<max(Int(0.15 / Self.cell), nz - Int(0.15 / Self.cell)) {
                    let here = weight(s, n, (z - 1)...(z + 1))
                    if here >= 6, weight(s, n, (z + 3)...(z + 6)) < here * 0.15, weight(s, n, (z - 6)...(z - 3)) < here * 0.15 { tops[z].append(s * nn + n) }
                }
            }
        }
        var found: [Projection] = []
        for z in tops.indices.sorted(by: { tops[$0].count > tops[$1].count }) where tops[z].count >= 30 {
            for patch in patches(tops[z]) {
                guard let p = projection(wall: wall, patch: patch, top: (Double(z) + 0.5) * Self.cell) else { continue }
                let clash = found.contains { $0.scanned.offset < p.scanned.offset + p.scanned.width && p.scanned.offset < $0.scanned.offset + $0.scanned.width }
                if !clash { found.append(p) }
            }
        }
        return found.sorted { $0.scanned.offset < $1.scanned.offset }
    }

    /// Zusammenhängende Flächen.
    private func patches(_ cells: [Int]) -> [[Int]] {
        var open = Set(cells), out: [[Int]] = []
        while let first = open.popFirst() {
            var patch = [first], k = 0
            while k < patch.count {
                let s = patch[k] / nn, n = patch[k] % nn
                k += 1
                for ds in -2...2 { for dn in -2...2 where n + dn >= 0 && n + dn < nn {
                    if let next = open.remove((s + ds) * nn + n + dn) { patch.append(next) }
                } }
            }
            if patch.count >= 30 { out.append(patch) }
        }
        return out
    }

    private func projection(wall: Int, patch: [Int], top: Double) -> Projection? {
        // Grober Umriss: alles, was mindestens zur Hälfte belegt ist.
        func range(_ values: [Int]) -> ClosedRange<Double>? {
            let counts = Dictionary(values.map { ($0, 1) }, uniquingKeysWith: +), full = counts.values.sorted()[counts.count * 3 / 4]
            let solid = counts.filter { $0.value * 2 >= full }.keys
            guard let lo = solid.min(), let hi = solid.max() else { return nil }
            return (Double(lo) * Self.cell)...(Double(hi + 1) * Self.cell)
        }
        guard let along = range(patch.map { $0 / nn }), let across = range(patch.map { $0 % nn }),
              // Bis an die Wand heran, sonst ist es ein Tisch oder ein WC-Deckel.
              across.lowerBound < 0.07, across.upperBound > 0.05, across.upperBound < 0.65, along.upperBound - along.lowerBound > 0.15 else { return nil }

        // Vorderseite
        let body = samples.filter { $0.s > along.lowerBound + 0.02 && $0.s < along.upperBound - 0.02 }
        guard let front = peak(body.filter { $0.z > 0.1 && $0.z < top - 0.04 }, \.n, near: across.upperBound, within: 0.05) else { return nil }
        let columns = Int((along.upperBound - along.lowerBound - 0.04) / 0.04), rows = Int((top - 0.14) / 0.04)
        guard columns > 0, rows > 0 else { return nil }
        let covered = Set(body.compactMap { p -> Int? in
            guard abs(p.n - front) < 0.03, p.z > 0.1, p.z < top - 0.04 else { return nil }
            return Int((p.s - along.lowerBound - 0.02) / 0.04) * 1000 + Int((p.z - 0.1) / 0.04)
        }).count
        // Ein WC davor verdeckt einen Teil, ein Waschbecken hat gar keine Vorderseite bis zum Boden.
        guard Double(covered) > 0.5 * Double(columns * rows) else { return nil }

        // Bezug: Wand direkt darüber, Boden direkt davor.
        let back = peak(body.filter { $0.z > top + 0.05 && $0.z < top + 0.35 }, \.n, near: 0, within: 0.07) ?? 0
        let ground = peak(body.filter { $0.n > front + 0.05 && $0.n < front + 0.5 }, \.z, near: 0, within: 0.08) ?? 0
        let lid = peak(body.filter { $0.n > 0.03 && $0.n < front - 0.03 }, \.z, near: top, within: 0.04) ?? top

        // Seiten: entweder die Nachbarwand oder eine eigene Fläche.
        func neighbor(_ near: Double) -> Double {
            peak(samples.filter { $0.n > 0.05 && $0.n < front + 0.3 && $0.z > top + 0.05 && $0.z < top + 0.35 }, \.s, near: near, within: 0.07) ?? near
        }
        func side(_ near: Double) -> Double {
            peak(samples.filter { $0.n > back + 0.03 && $0.n < front - 0.03 && $0.z > 0.1 && $0.z < top - 0.04 }, \.s, near: near, within: 0.04) ?? near
        }
        let left = neighbor(0), right = neighbor(length), flushLeft = along.lowerBound < left + 0.06, flushRight = along.upperBound > right - 0.06
        let from = flushLeft ? left : side(along.lowerBound), to = flushRight ? right : side(along.upperBound)
        guard to - from > 0.15, front - back > 0.05, lid - ground < ceiling - 0.15 else { return nil }
        let width = min(length, to - from)
        return Projection(wall: wall, scanned: .init(offset: flushLeft ? 0 : flushRight ? length - width : from - left, width: width, depth: front - back, height: lid - ground), flushLeft: flushLeft, flushRight: flushRight)
    }

    /// Wo sich die Punkte am dichtesten häufen. nil, wenn es dort kaum welche gibt.
    private func peak(_ samples: [Sample], _ value: KeyPath<Sample, Double>, near: Double, within: Double) -> Double? {
        let step = 0.002, count = Int(2 * within / step) + 1
        var bins = [Double](repeating: 0, count: count), total = 0
        let close = samples.compactMap { p -> (Double, Double)? in abs(p[keyPath: value] - near) <= within ? (p[keyPath: value], p.weight) : nil }
        for (v, w) in close { bins[Int((v - near + within) / step)] += w; total += 1 }
        guard total >= 20 else { return nil }
        // Über 1 cm geglättet, dann Schwerpunkt um den Gipfel.
        let smooth = bins.indices.map { i in (-2...2).reduce(0.0) { $0 + (bins.indices.contains(i + $1) ? bins[i + $1] : 0) } }
        let top = near - within + (Double(smooth.indices.max { smooth[$0] < smooth[$1] }!) + 0.5) * step
        let core = close.filter { abs($0.0 - top) < 0.008 }, weight = core.reduce(0) { $0 + $1.1 }
        return core.reduce(0) { $0 + $1.0 * $1.1 } / weight
    }
}

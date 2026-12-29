import Foundation

/// Grundriss, dessen Wände aus der Punktwolke stammen. RoomPlan gibt nur noch vor, wo ungefähr gesucht wird.
struct Survey: Codable, Equatable {
    struct Wall: Codable, Equatable {
        /// Standardabweichung der Lage in Metern.
        var sigma: Double
        /// Abstand der beiden Schichten, wenn die Wand doppelt erfasst ist.
        var split: Double?
        /// In der Punktwolke gefunden, sonst gilt weiter die Lage aus RoomPlan.
        var found: Bool
    }

    /// Gleiche Wände und Öffnungen wie in ScannedPlan(raw), nur genauer.
    var plan: ScannedPlan
    var walls: [Wall]
    /// Die Verschiebung unterwegs ist herausgerechnet. Punktwolken aus früheren Versionen der App sind es nicht.
    var aligned: Bool
    /// Ecken in den Koordinaten des Scans, passend zu den Fotos. nil bei Räumen aus früheren Versionen der App.
    var corners: [Vec]?
}

extension Survey {
    /// Annahmen als Standardabweichung. An simulierten Räumen geprüft, an echten noch nicht.
    private enum Sigma {
        static let aligned = 0.005, raw = 0.01
        /// Entfernungen misst das LiDAR um einige Promille zu lang oder zu kurz.
        static let scale = 0.003
        /// Ohne Ausrichtung wächst der Fehler mit der Strecke, die man beim Scannen geht.
        static let rawScale = 0.008
        /// Lage einer Wand, die nur RoomPlan kennt.
        static let roomPlan = 0.015
    }

    init(points: [PointCloud.Point], raw: RawScan, aligned: Bool) throws {
        let corners = try raw.corners, floor = try raw.floor, rough = try ScannedPlan(raw), n = corners.count
        let faces = corners.indices.map { i -> WallFace? in
            let a = corners[i], d = corners.at(i + 1) - a
            let holes = rough.openings.filter { $0.wall == i }
            return WallFace(points, start: a, direction: d.unit, length: d.length, floor: floor, ceiling: rough.height, holes: holes)
        }
        // Ecken sind die Schnittpunkte benachbarter Wände.
        let lines = corners.indices.map { i -> (from: Vec, along: Vec) in
            let a = corners[i], u = (corners.at(i + 1) - a).unit, inward = Vec(u.y, -u.x)
            guard let f = faces[i] else { return (a, u) }
            return (a + inward * f.offset, (u + inward * f.slope).unit)
        }
        var refined = corners.indices.map { i -> Vec in
            let p = lines[(i + n - 1) % n], q = lines[i], sine = p.along.cross(q.along)
            guard abs(sine) > sin(15 * .pi / 180) else {
                // Versatz oder flacher Knick: Die Ecke rückt quer zur Wand mit.
                return corners[i] + ((p.from + p.along * (corners[i] - p.from).dot(p.along) - corners[i]) + (q.from + q.along * (corners[i] - q.from).dot(q.along) - corners[i])) * 0.5
            }
            return p.from + p.along * ((q.from - p.from).cross(q.along) / sine)
        }
        var usable = refined.indices.allSatisfy { (refined[$0] - corners[$0]).length < 0.15 && (refined.at($0 + 1) - refined[$0]).dot(corners.at($0 + 1) - corners[$0]) > 0 } && !refined.selfIntersects
        // Die Lasermaße zu Öffnungen hängen an deren Reihenfolge, sie muss gleich bleiben.
        if usable { usable = try ScannedPlan(raw, corners: refined).openings.map { [$0.kind.rawValue, "\($0.wall)"] } == rough.openings.map { [$0.kind.rawValue, "\($0.wall)"] } }
        if !usable { refined = corners }

        walls = faces.map { f in
            guard usable, let f else { return Wall(sigma: Sigma.roomPlan, split: nil, found: false) }
            let base = aligned ? Sigma.aligned : Sigma.raw
            return Wall(sigma: (base * base + f.spread * f.spread + pow((f.split ?? 0) / 2, 2)).squareRoot(), split: f.split, found: true)
        }
        plan = try ScannedPlan(raw, corners: refined)
        self.corners = refined
        let lengths = plan.corners.wallLengths, sigma = walls.map(\.sigma)
        // Die Länge einer Wand hängt an der Lage ihrer beiden Nachbarn.
        plan.sigma = lengths.indices.map { i in
            let a = sigma[(i + n - 1) % n], b = sigma[(i + 1) % n], s = (aligned ? Sigma.scale : Sigma.rawScale) * lengths[i]
            return (a * a + b * b + s * s).squareRoot()
        }
        self.aligned = aligned

        if let step = Self.step(faces.compactMap { $0 }) {
            plan.notes.append("In etwa \(decimal(step.height, digits: 1))\u{a0}m Höhe springen Wände um \(decimal(step.depth * 100, digits: 1))\u{a0}cm zurück, wie über einer Fliesenkante. Die Maße aus dem Scan gelten darunter, miss auch dort.")
        }
        if let c = Ceiling(points, corners: refined, floor: floor, height: rough.height) {
            plan.height = (c.low + c.high) / 2
            if c.high - c.low > 0.03 {
                plan.notes.removeAll { $0.hasPrefix("Die Wände sind verschieden hoch.") }
                plan.notes.append("Die Decke ist schräg: \(meters(c.low)) an der niedrigsten und \(meters(c.high)) an der höchsten Stelle. Eine Dachschräge bitte im Raumplaner ergänzen.")
            }
        }
    }

    /// Doppelt erfasste Wände, die noch kein Lasermaß absichert.
    func doubled(_ m: Measurements) -> [Int] {
        let n = walls.count
        return walls.indices.filter { walls[$0].split != nil && m.walls[($0 + n - 1) % n] == nil && m.walls[($0 + 1) % n] == nil }
    }

    fileprivate func note(doubled i: Int) -> String {
        let n = walls.count, neighbors = [(i + n - 1) % n + 1, (i + 1) % n + 1].sorted()
        return "Wand \(i + 1) ist im Scan doppelt erfasst, etwa \(decimal((walls[i].split ?? 0) * 100, digits: 0))\u{a0}cm auseinander. Miss Wand \(neighbors[0]) oder \(neighbors[1]) mit dem Laser nach."
    }

    /// Höhe, ab der mehrere Wände gemeinsam zurückspringen.
    private static func step(_ faces: [WallFace]) -> (height: Double, depth: Double)? {
        let steps = faces.compactMap(\.step)
        guard steps.count >= 2 else { return nil }
        let height = median(steps.map(\.height)), same = steps.filter { abs($0.height - height) < 0.12 }
        return same.count >= 2 ? (height, median(same.map(\.depth))) : nil
    }
}

extension ScanRecord {
    /// Was der Mensch prüfen sollte.
    var notes: [String] { (survey.map { s in s.doubled(measurements).map(s.note(doubled:)) } ?? []) + measured.notes }
}

/// Eine Wand in der Punktwolke, zerlegt in Felder von 15 cm. n zeigt in den Raum.
private struct WallFace {
    struct Cell { var s, z, n: Double; var split: Double? }

    static let size = 0.15, reach = 0.1
    /// Lage der Wand am linken Ende und Steigung gegenüber RoomPlan.
    var offset = 0.0, slope = 0.0
    /// Wie stark die Lage über die Wand hinweg schwankt.
    var spread = 0.0
    var split: Double?
    var step: (height: Double, depth: Double)?

    init?(_ points: [PointCloud.Point], start: Vec, direction u: Vec, length: Double, floor: Double, ceiling: Double, holes: [ScannedPlan.Opening]) {
        let inward = Vec(u.y, -u.x), edge = min(0.1, length / 4), columns = max(1, Int(((length - 2 * edge) / Self.size).rounded())), rows = max(1, Int((ceiling - 0.2) / Self.size))
        let width = (length - 2 * edge) / Double(columns)
        guard length > 0.08 else { return nil }
        var fields = [[(n: Double, w: Double)]](repeating: [], count: columns * rows)
        for p in points {
            let q = Vec(Double(p.position.x), Double(p.position.y)) - start, n = q.dot(inward), s = q.dot(u), z = Double(p.position.z) - floor
            guard abs(n) < Self.reach, s > edge, s < length - edge, z > 0.1 else { continue }
            let c = Int((s - edge) / width), r = Int((z - 0.1) / Self.size)
            // Rahmen und Laibungen gehören nicht zur Wand.
            guard c < columns, r < rows, !holes.contains(where: { s > $0.offset - 0.1 && s < $0.offset + $0.width + 0.1 && z > $0.sill - 0.1 && z < $0.sill + $0.height + 0.1 }) else { continue }
            fields[r * columns + c].append((n, Double(min(p.hits, 20))))
        }
        let cells = fields.enumerated().compactMap { k, f in Self.cell(f, s: edge + (Double(k % columns) + 0.5) * width, z: 0.1 + (Double(k / columns) + 0.5) * Self.size) }
        guard cells.count >= max(4, columns * rows / 12) else { return nil }

        // Wo die meisten Felder liegen, ist die Wand. Möbel davor und Nischen zählen dann nicht mehr mit.
        let middle = Self.densest(cells.map(\.n))
        var a = middle, b = 0.0
        for _ in 0..<20 {
            var w = 0.0, ws = 0.0, wss = 0.0, wn = 0.0, wsn = 0.0
            for c in cells {
                let t = (c.n - a - b * c.s) / 0.02
                guard abs(t) < 1 else { continue }
                let v = pow(1 - t * t, 2)
                w += v; ws += v * c.s; wss += v * c.s * c.s; wn += v * c.n; wsn += v * c.s * c.n
            }
            guard w > 0 else { return nil }
            // Kurze Stücke geben keine Richtung her: Je kürzer, desto mehr gilt die aus RoomPlan.
            let ms = ws / w, spanned = wss - ws * ms + 0.5
            b = (wsn - ms * wn) / spanned
            a = wn / w - b * ms
        }
        offset = a
        slope = b
        let rest = cells.map { (cell: $0, miss: $0.n - a - b * $0.s) }.filter { abs($0.miss) < 0.045 }
        guard rest.count >= 4 else { return nil }

        // Ein Absatz über die ganze Breite ist echt, etwa oberhalb der Fliesen. Versatz auf gleicher Höhe kommt vom Scan.
        var level = [Double](repeating: 0, count: rest.count)
        if let s = Self.step(rest.map { ($0.cell.z, $0.miss) }) {
            step = (s.height, s.depth)
            for (i, r) in rest.enumerated() { level[i] = r.cell.z > s.height ? s.above : s.below }
            offset += s.below
        }
        let left = zip(rest, level).map { $0.miss - $1 }
        // Halbiert: Der Mittelwert liegt besser als ein einzelnes Feld.
        spread = 0.5 * (left.reduce(0) { $0 + $1 * $1 } / Double(left.count)).squareRoot()
        let doubled = cells.compactMap(\.split)
        if doubled.count >= 3, Double(doubled.count) > 0.15 * Double(cells.count) { split = median(doubled) }
    }

    /// Lage eines Felds. Zwei getrennte Schichten verraten, dass der Scan sich dort verschoben hat.
    private static func cell(_ f: [(n: Double, w: Double)], s: Double, z: Double) -> Cell? {
        guard f.count >= 25 else { return nil }
        let step = 0.002, count = Int(2 * reach / step) + 1
        var bins = [Double](repeating: 0, count: count)
        for (n, w) in f { bins[Int((n + reach) / step)] += w }
        let smooth = bins.indices.map { i in (-2...2).reduce(0.0) { $0 + (bins.indices.contains(i + $1) ? bins[i + $1] : 0) } }
        let top = smooth.indices.max { smooth[$0] < smooth[$1] }!
        func center(_ i: Int) -> Double {
            let m = (Double(i) + 0.5) * step - reach, near = f.filter { abs($0.n - m) < 0.008 }, w = near.reduce(0) { $0 + $1.w }
            return near.reduce(0) { $0 + $1.n * $1.w } / w
        }
        var cell = Cell(s: s, z: z, n: center(top))
        let others = smooth.indices.filter { i in
            let gap = abs(i - top)
            guard gap >= 7, gap <= 25, smooth[i] > 0.35 * smooth[top] else { return false }
            return smooth[min(i, top)...max(i, top)].min()! < 0.6 * smooth[i]
        }
        if let other = others.max(by: { smooth[$0] < smooth[$1] }) { cell.split = abs(center(other) - cell.n) }
        return cell
    }

    private static func densest(_ values: [Double]) -> Double {
        let best = values.max { a, b in values.filter { abs($0 - a) < 0.008 }.count < values.filter { abs($0 - b) < 0.008 }.count }!
        return median(values.filter { abs($0 - best) < 0.008 })
    }

    /// Teilt die Felder an der Höhe, die den größten gleichmäßigen Sprung ergibt.
    private static func step(_ v: [(z: Double, miss: Double)]) -> (height: Double, depth: Double, below: Double, above: Double)? {
        let heights = Set(v.map(\.z)).sorted()
        var best: (height: Double, depth: Double, below: Double, above: Double)?
        for (lower, upper) in zip(heights, heights.dropFirst()) where lower > 0.7 {
            let h = (lower + upper) / 2, below = v.filter { $0.z < h }.map(\.miss), above = v.filter { $0.z > h }.map(\.miss)
            guard below.count >= 6, above.count >= 6 else { continue }
            let p = median(below), q = median(above), depth = p - q
            let noise = median(below.map { abs($0 - p) } + above.map { abs($0 - q) })
            if depth > 0.008, depth > 3 * noise, depth > best?.depth ?? 0 { best = (h, depth, p, q) }
        }
        return best
    }
}

/// Lichte Höhe an der niedrigsten und höchsten Ecke.
private struct Ceiling {
    var low, high: Double

    init?(_ points: [PointCloud.Point], corners: [Vec], floor: Double, height: Double) {
        struct Field { var top: [Double] = [], bottom: [Double] = [] }
        var fields: [SIMD2<Int32>: Field] = [:]
        for p in points {
            let z = Double(p.position.z) - floor, cell = SIMD2(Int32((p.position.x / 0.2).rounded(.down)), Int32((p.position.y / 0.2).rounded(.down)))
            if abs(z - height) < 0.2 { fields[cell, default: Field()].top.append(z) } else if abs(z) < 0.06 { fields[cell, default: Field()].bottom.append(z) }
        }
        func inside(_ c: SIMD2<Int32>) -> Vec? {
            let m = Vec((Double(c.x) + 0.5) * 0.2, (Double(c.y) + 0.5) * 0.2)
            return corners.contains(m) ? m : nil
        }
        let ground = fields.compactMap { inside($0.key) != nil && $0.value.bottom.count >= 25 ? median($0.value.bottom) : nil }
        let tops = fields.compactMap { c, f -> (at: Vec, z: Double)? in
            guard let m = inside(c), f.top.count >= 25 else { return nil }
            let z = median(f.top)
            // Nur ebene Felder: An der Kante zur Wand mischen sich deren Punkte darunter.
            return Double(f.top.filter { abs($0 - z) < 0.015 }.count) > 0.7 * Double(f.top.count) ? (m, z) : nil
        }
        guard ground.count >= 3, tops.count >= 6 else { return nil }
        // Ebene z = a + b x + c y, Ausreißer zählen kaum.
        let mid = corners.reduce(Vec(0, 0), +) * (1 / Double(corners.count))
        var plane = (a: median(tops.map(\.z)), b: 0.0, c: 0.0)
        for _ in 0..<15 {
            var m = [[Double]](repeating: [0, 0, 0], count: 3), r = [0.0, 0.0, 0.0]
            for t in tops {
                let d = t.at - mid, miss = t.z - plane.a - plane.b * d.x - plane.c * d.y, w = 1 / (1 + pow(miss / 0.01, 2)), row = [1, d.x, d.y]
                for i in 0..<3 { r[i] += w * row[i] * t.z; for j in 0..<3 { m[i][j] += w * row[i] * row[j] } }
            }
            for i in 1..<3 { m[i][i] += 0.05 }
            let x = solveCholesky(cholesky(m), r)
            plane = (x[0], x[1], x[2])
        }
        let bottom = median(ground), z = corners.map { plane.a + plane.b * ($0 - mid).x + plane.c * ($0 - mid).y - bottom }
        low = z.min()!
        high = z.max()!
        guard abs((low + high) / 2 - height) < 0.15 else { return nil }
    }
}

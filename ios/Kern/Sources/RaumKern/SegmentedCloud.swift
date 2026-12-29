import Foundation
import simd

/// Punktwolke in kurzen Abschnitten des Scans.
///
/// Das iPhone verschätzt sich unterwegs mit seiner eigenen Lage. Innerhalb weniger Sekunden fällt das nicht ins Gewicht,
/// über den ganzen Scan sind es Zentimeter. Deshalb bleibt jeder Abschnitt für sich, bis merged() alle so verschiebt und dreht,
/// dass gemeinsam gesehene Flächen aufeinanderliegen.
struct SegmentedCloud {
    struct Segment {
        /// Mittlerer Standort der Kamera. Um ihn dreht sich die Korrektur.
        var camera: SIMD3<Double>
        var points: [PointCloud.Point]
        /// Erstes und letztes Tiefenbild des Abschnitts in Sekunden.
        var from = 0.0, to = 0.0
    }

    /// So viele Punkte bleiben höchstens im Arbeitsspeicher, je 16 Byte.
    static let limit = 8_000_000

    private(set) var segments: [Segment] = []
    private var open = PointCloud()
    private var start: (time: Double, position: SIMD3<Float>, forward: SIMD3<Float>)?
    private var cameras = SIMD3<Double>.zero, frames = 0.0, last = 0.0
    private var spacing: Float = 0.01

    var isEmpty: Bool { segments.isEmpty && open.count == 0 }

    /// Vor den Punkten eines Tiefenbilds aufrufen. Beginnt nach ein paar Schritten oder Sekunden einen neuen Abschnitt.
    mutating func begin(time: Double, camera: DepthCamera) {
        let position = camera.position, forward = camera.forward
        if let s = start {
            // Lange Scans bekommen längere Abschnitte, sonst dauert das Ausrichten zu lange.
            let stretch = Float(1 + segments.count / 40)
            if simd_distance(position, s.position) > 0.35 * stretch || simd_dot(forward, s.forward) < cos(0.45 * min(stretch, 3)) || time - s.time > 3 * Double(stretch) { close() }
        }
        if start == nil { start = (time, position, forward) }
        cameras += SIMD3(Double(position.x), Double(position.y), Double(position.z))
        frames += 1
        last = time
    }

    mutating func add(_ p: SIMD3<Float>) { open.add(p) }

    private mutating func close() {
        defer { open = PointCloud(spacing: spacing); start = nil; cameras = .zero; frames = 0 }
        // Einzelne Treffer sind meist Messfehler.
        let kept = open.points.filter { $0.hits >= 2 }
        guard kept.count > 500 else { return }
        segments.append(Segment(camera: cameras / max(1, frames), points: kept, from: start?.time ?? last, to: last))
        while segments.reduce(0, { $0 + $1.points.count }) > Self.limit {
            spacing *= 2
            for i in segments.indices {
                var coarse = PointCloud(spacing: spacing)
                for p in segments[i].points { coarse.insert(p) }
                segments[i].points = Array(coarse.points)
            }
        }
    }

    /// Mittlerer Standort der Kamera über den ganzen Scan.
    var middle: SIMD3<Double> { segments.isEmpty ? .zero : segments.reduce(.zero) { $0 + $1.camera } / Double(segments.count) }

    /// Schließt den Scan ab und liefert eine einzige, in sich stimmige Punktwolke.
    mutating func merged() -> (cloud: PointCloud, alignment: Alignment, correction: DriftCorrection) {
        close()
        let alignment = Alignment(segments)
        var cloud = PointCloud(spacing: spacing)
        for (s, move) in zip(segments, alignment.moves) {
            let m = move.rotation, turn = simd_float3x3(SIMD3<Float>(m[0]), SIMD3<Float>(m[1]), SIMD3<Float>(m[2])), c = SIMD3<Float>(s.camera), t = SIMD3<Float>(s.camera + move.shift)
            for p in s.points { cloud.add(PointCloud.Point(position: turn * (p.position - c) + t, hits: p.hits)) }
        }
        return (cloud, alignment, DriftCorrection(segments, alignment))
    }
}

extension DepthCamera {
    /// Standort und Blickrichtung in den Koordinaten der Punktwolke.
    var position: SIMD3<Float> { SIMD3(transform.columns.3.x, -transform.columns.3.z, transform.columns.3.y) }
    var forward: SIMD3<Float> { SIMD3(-transform.columns.2.x, transform.columns.2.z, -transform.columns.2.y) }
}

/// Rückt Fotos genauso zurecht wie die Punkte, die im selben Augenblick entstanden sind.
struct DriftCorrection {
    private let steps: [(from: Double, to: Double, camera: SIMD3<Double>, move: Alignment.Move)]

    init(_ segments: [SegmentedCloud.Segment], _ alignment: Alignment) {
        steps = zip(segments, alignment.moves).map { ($0.from, $0.to, $0.camera, $1) }
    }

    func apply(_ c: PhotoCamera, time: Double) -> PhotoCamera {
        func away(_ s: (from: Double, to: Double, camera: SIMD3<Double>, move: Alignment.Move)) -> Double { max(s.from - time, time - s.to, 0) }
        guard let step = steps.min(by: { away($0) < away($1) }) else { return c }
        var m = c
        m.position = step.move.apply(c.position, around: step.camera)
        m.right = step.move.rotation * c.right
        m.down = step.move.rotation * c.down
        return m
    }
}

/// Korrektur der einzelnen Abschnitte.
struct Alignment {
    /// Drehung um die Kamera (Achse mal Winkel) und Verschiebung.
    struct Move {
        var turn = SIMD3<Double>.zero, shift = SIMD3<Double>.zero
        var rotation: simd_double3x3 {
            let angle = simd_length(turn)
            return angle < 1e-12 ? matrix_identity_double3x3 : simd_double3x3(simd_quatd(angle: angle, axis: turn / angle))
        }
        func apply(_ p: SIMD3<Double>, around c: SIMD3<Double>) -> SIMD3<Double> { rotation * (p - c) + c + shift }
    }

    var moves: [Move]
    /// Wie weit dieselben Flächen in verschiedenen Abschnitten im Mittel auseinanderliegen, in Metern.
    var before = 0.0, after = 0.0
    /// Größte Verschiebung zwischen zwei Abschnitten.
    var drift: Double {
        var most = 0.0
        for a in moves { for b in moves { most = max(most, simd_distance(a.shift, b.shift)) } }
        return most
    }

    static let mark = "ausgerichtet"
    /// Für den Kopf der Datei. nil, wenn es nichts auszurichten gab.
    var note: String? {
        guard moves.count > 1 else { return nil }
        return "\(Self.mark), \(moves.count) Abschnitte, Verschiebung \(String(format: "%.4f", drift)), Streuung \(String(format: "%.4f -> %.4f", before, after))"
    }

    /// Annahmen als Standardabweichung.
    struct Sigma {
        /// Lage eines Flächenstücks. Benachbarte Stücke irren gemeinsam, deshalb größer als das Rauschen.
        var surface = 0.015
        /// Fehler der Eigenbewegung von einem Abschnitt zum nächsten. Neigung misst das iPhone über die Schwerkraft viel genauer.
        var step = 0.006, yaw = 0.0015, tilt = 0.0004
        /// Hält nur fest, was sonst frei wäre: Lage und Drehung des Ganzen.
        var anchor = 0.1, anchorTurn = 0.02, anchorTilt = 0.02

        /// Zwischen zwei Räumen vergehen Minuten statt Sekunden. Die Senkrechte steht fest, sonst kippt die Wohnung als Ganzes.
        static let rooms = Sigma(step: 0.03, yaw: 0.008, tilt: 0.0004, anchor: 0.3, anchorTurn: 0.05, anchorTilt: 0.0004)
    }

    /// Flächenstücke eines ganzen Raums. Sie genügen, um ihn später an andere anzulegen.
    struct Faces {
        fileprivate var surfels: [Surfel]
        var camera: SIMD3<Double>
    }

    fileprivate struct Surfel { var segment: Int; var center, normal: SIMD3<Double>; var weight: Double; var oriented = false }

    init(_ segments: [SegmentedCloud.Segment]) {
        moves = segments.map { _ in Move() }
        guard segments.count > 1 else { return }
        align(segments.enumerated().flatMap { Self.surfels($1.points, segment: $0) }, segments.map(\.camera), Sigma())
    }

    /// Legt ganze Räume aneinander, die im selben Koordinatensystem aufgenommen sind.
    /// Durch offene Türen sieht das LiDAR Boden, Decke und Wände des Nachbarraums, daran richten sie sich aus.
    init(rooms: [Faces]) {
        moves = rooms.map { _ in Move() }
        guard rooms.count > 1 else { return }
        align(rooms.enumerated().flatMap { k, r in r.surfels.map { var s = $0; s.segment = k; return s } }, rooms.map(\.camera), .rooms)
    }

    static func faces(_ points: some Collection<PointCloud.Point>, camera: SIMD3<Double>) -> Faces {
        // Beide Seiten einer dünnen Zwischenwand dürfen nicht als dieselbe Fläche gelten. Die Seite verrät die Kamera.
        Faces(surfels: surfels(Array(points), segment: 0).map { s in
            var s = s
            if simd_dot(s.normal, camera - s.center) < 0 { s.normal = -s.normal }
            s.oriented = true
            return s
        }, camera: camera)
    }

    private mutating func align(_ surfels: [Surfel], _ cameras: [SIMD3<Double>], _ sigma: Sigma) {
        let rounds = 14
        for round in 0..<rounds {
            // Erst großzügig zuordnen, dann immer strenger, damit Bewegtes und falsche Paare nicht stören.
            let tolerance = max(0.008, 0.05 * pow(0.75, Double(round)))
            let error = improve(surfels, cameras, sigma, tolerance: tolerance)
            if round == 0 { before = error }
        }
        after = Self.groups(surfels, moves, cameras).spread
        // Passt danach nichts besser zusammen, bleibt alles, wie es war.
        if after > before { moves = moves.map { _ in Move() }; after = before }
    }

    /// Ebene Flächenstücke von 10 cm in den Koordinaten ihres Abschnitts.
    private static func surfels(_ points: [PointCloud.Point], segment: Int) -> [Surfel] {
        struct Sum { var w = 0.0, n = 0, p = SIMD3<Double>.zero, xx = 0.0, xy = 0.0, xz = 0.0, yy = 0.0, yz = 0.0, zz = 0.0 }
        var cells: [SIMD3<Int32>: Sum] = [:]
        for q in points {
            let p = SIMD3<Double>(q.position), cell = SIMD3<Int32>((q.position / 0.1).rounded(.down)), w = Double(min(q.hits, 10))
            // Bezogen auf die Zelle, das hält die Summen klein und genau.
            let d = p - SIMD3<Double>(cell) * 0.1
            cells[cell, default: Sum()].w += w
            cells[cell]!.n += 1
            cells[cell]!.p += d * w
            cells[cell]!.xx += w * d.x * d.x; cells[cell]!.xy += w * d.x * d.y; cells[cell]!.xz += w * d.x * d.z
            cells[cell]!.yy += w * d.y * d.y; cells[cell]!.yz += w * d.y * d.z; cells[cell]!.zz += w * d.z * d.z
        }
        return cells.compactMap { cell, s in
            guard s.n >= 25 else { return nil }
            let m = s.p / s.w
            let c = simd_double3x3(rows: [SIMD3(s.xx, s.xy, s.xz), SIMD3(s.xy, s.yy, s.yz), SIMD3(s.xz, s.yz, s.zz)]) * (1 / s.w) - simd_double3x3(rows: [m * m.x, m * m.y, m * m.z])
            let e = eigen(c)
            // Flach und in beide Richtungen ausgedehnt, sonst ist es eine Kante oder Kleinkram.
            guard e.values[0] < 0.009 * 0.009, e.values[1] > 0.018 * 0.018 else { return nil }
            return Surfel(segment: segment, center: SIMD3<Double>(cell) * 0.1 + m, normal: e.normal, weight: min(1, Double(s.n) / 80))
        }
    }

    private struct Member { var segment: Int; var center: SIMD3<Double>; var weight: Double; var height: Double }
    private struct Group { var normal: SIMD3<Double>; var members: [Member] }

    /// Flächenstücke verschiedener Abschnitte, die an derselben Stelle liegen und in dieselbe Richtung zeigen.
    private static func groups(_ surfels: [Surfel], _ moves: [Move], _ cameras: [SIMD3<Double>]) -> (all: [Group], spread: Double) {
        let turns = moves.map(\.rotation), size = 0.24
        let placed = surfels.map { s in (s.segment, turns[s.segment] * (s.center - cameras[s.segment]) + cameras[s.segment] + moves[s.segment].shift, turns[s.segment] * s.normal, s.weight, s.oriented) }
        var out: [Group] = [], sum = 0.0, total = 0.0
        // Zwei gegeneinander versetzte Raster: Was im einen auf der Grenze liegt, liegt im anderen in der Mitte.
        for shift in [0.0, size / 2] {
            var cells: [SIMD3<Int32>: [Group]] = [:]
            for (segment, p, normal, weight, oriented) in placed {
                let cell = SIMD3<Int32>(((p + shift) / size).rounded(.down))
                var list = cells[cell] ?? []
                let k = list.firstIndex { g in (oriented ? simd_dot(g.normal, normal) : abs(simd_dot(g.normal, normal))) > 0.9 && abs(simd_dot(g.normal, p - g.members[0].center)) < 0.08 }
                let member = Member(segment: segment, center: p, weight: weight, height: 0)
                if let k {
                    // Die Richtung der Gruppe ist das Mittel ihrer Mitglieder.
                    let n = Double(list[k].members.count), same = simd_dot(list[k].normal, normal) < 0 ? -normal : normal
                    list[k].normal = simd_normalize(list[k].normal * n + same)
                    list[k].members.append(member)
                } else { list.append(Group(normal: normal, members: [member])) }
                cells[cell] = list
            }
            for var g in cells.values.joined() where g.members.contains(where: { $0.segment != g.members[0].segment }) {
                for i in g.members.indices { g.members[i].height = simd_dot(g.normal, g.members[i].center) }
                let heights = g.members.map(\.height), middle = median(heights)
                for i in g.members.indices { g.members[i].height -= middle; sum += g.members[i].weight * abs(g.members[i].height); total += g.members[i].weight }
                out.append(g)
            }
        }
        return (out, total > 0 ? sum / total : 0)
    }

    /// Ein Schritt der Ausgleichsrechnung. Liefert die mittlere Abweichung davor.
    private mutating func improve(_ surfels: [Surfel], _ cameras: [SIMD3<Double>], _ sigma: Sigma, tolerance: Double) -> Double {
        let n = moves.count, size = 6 * n
        var a = [Double](repeating: 0, count: size * size), g = [Double](repeating: 0, count: size)
        func add(_ i: Int, _ j: Int, _ v: Double) { a[i * size + j] += v }

        let (groups, spread) = Self.groups(surfels, moves, cameras)
        let precision = 1 / (sigma.surface * sigma.surface)
        for group in groups {
            // Die Höhe der gemeinsamen Fläche ist selbst unbekannt und wird herausgerechnet.
            var sums: [Int: [Double]] = [:], w = 0.0, wr = 0.0
            for m in group.members {
                let v = m.weight * precision / (1 + pow(m.height / tolerance, 2)), arm = m.center - cameras[m.segment] - moves[m.segment].shift, c = simd_cross(arm, group.normal)
                let row = [c.x, c.y, c.z, group.normal.x, group.normal.y, group.normal.z], base = 6 * m.segment
                for i in 0..<6 {
                    g[base + i] -= v * row[i] * m.height
                    for j in 0..<6 { add(base + i, base + j, v * row[i] * row[j]) }
                }
                var s = sums[m.segment] ?? [Double](repeating: 0, count: 6)
                for i in 0..<6 { s[i] += v * row[i] }
                sums[m.segment] = s
                w += v
                wr += v * m.height
            }
            for (p, x) in sums {
                for i in 0..<6 { g[6 * p + i] += x[i] * wr / w }
                for (q, y) in sums { for i in 0..<6 { let k = x[i] / w; for j in 0..<6 { add(6 * p + i, 6 * q + j, -k * y[j]) } } }
            }
        }

        /// Beobachtung aus einzelnen Unbekannten: Summe aus Faktor mal Unbekannter soll value werden.
        func observe(_ terms: [(Int, Double)], _ value: Double, _ deviation: Double) {
            let v = 1 / (deviation * deviation)
            for (i, x) in terms { g[i] += v * x * value; for (j, y) in terms { add(i, j, v * x * y) } }
        }
        let axes = [SIMD3<Double>(1, 0, 0), SIMD3(0, 1, 0), SIMD3(0, 0, 1)]
        for k in 0..<n {
            for i in 0..<3 {
                observe([(6 * k + i, 1)], -moves[k].turn[i], i == 2 ? sigma.anchorTurn : sigma.anchorTilt)
                observe([(6 * k + 3 + i, 1)], -moves[k].shift[i], sigma.anchor)
            }
            guard k + 1 < n else { continue }
            let middle = (cameras[k] + cameras[k + 1]) / 2
            // ARKit rückt seine Lage manchmal ruckartig zurecht. Solche Sprünge dürfen die übrige Bahn nicht verbiegen.
            let tear = simd_distance(moves[k].apply(middle, around: cameras[k]), moves[k + 1].apply(middle, around: cameras[k + 1])) / sigma.step
            let loose = (1 + tear * tear / 4).squareRoot()
            for i in 0..<3 {
                observe([(6 * k + i, 1), (6 * k + 6 + i, -1)], moves[k + 1].turn[i] - moves[k].turn[i], i == 2 ? sigma.yaw : sigma.tilt)
                // Am Übergang muss die Bahn der Kamera zusammenhängen.
                let p = simd_cross(middle - cameras[k], axes[i]), q = simd_cross(middle - cameras[k + 1], axes[i])
                let gap = moves[k].apply(middle, around: cameras[k])[i] - moves[k + 1].apply(middle, around: cameras[k + 1])[i]
                observe([(6 * k, p.x), (6 * k + 1, p.y), (6 * k + 2, p.z), (6 * k + 3 + i, 1), (6 * k + 6, -q.x), (6 * k + 7, -q.y), (6 * k + 8, -q.z), (6 * k + 9 + i, -1)], -gap, sigma.step * loose)
            }
        }
        let x = solve(&a, g)
        for k in 0..<n {
            moves[k].turn += SIMD3(x[6 * k], x[6 * k + 1], x[6 * k + 2])
            moves[k].shift += SIMD3(x[6 * k + 3], x[6 * k + 4], x[6 * k + 5])
        }
        return spread
    }
}

/// Löst ein symmetrisches Gleichungssystem nach Cholesky. a zeilenweise, wird überschrieben.
private func solve(_ a: inout [Double], _ b: [Double]) -> [Double] {
    let n = b.count
    var x = b
    a.withUnsafeMutableBufferPointer { a in
        for i in 0..<n {
            for j in 0...i {
                var s = a[i * n + j]
                for k in 0..<j { s -= a[i * n + k] * a[j * n + k] }
                a[i * n + j] = i == j ? max(s, 1e-12).squareRoot() : s / a[j * n + j]
            }
        }
        for i in 0..<n {
            for k in 0..<i { x[i] -= a[i * n + k] * x[k] }
            x[i] /= a[i * n + i]
        }
        for i in (0..<n).reversed() {
            for k in (i + 1)..<max(n, i + 1) { x[i] -= a[k * n + i] * x[k] }
            x[i] /= a[i * n + i]
        }
    }
    return x
}

/// Eigenwerte aufsteigend und die Richtung zum kleinsten, nach Jacobi.
private func eigen(_ m: simd_double3x3) -> (values: [Double], normal: SIMD3<Double>) {
    var a = m, v = matrix_identity_double3x3
    for _ in 0..<12 {
        for (p, q) in [(0, 1), (0, 2), (1, 2)] where abs(a[q][p]) > 1e-15 {
            let theta = 0.5 * atan2(2 * a[q][p], a[q][q] - a[p][p]), c = cos(theta), s = sin(theta)
            var r = matrix_identity_double3x3
            r[p][p] = c; r[q][q] = c; r[q][p] = s; r[p][q] = -s
            a = r.transpose * a * r
            v = v * r
        }
    }
    let order = [0, 1, 2].sorted { a[$0][$0] < a[$1][$1] }
    return (order.map { a[$0][$0] }, v[order[0]])
}

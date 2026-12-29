import Foundation

/// Mit dem Laser gemessene Werte in Metern. Alles darf fehlen.
struct Measurements: Codable, Equatable {
    struct Diagonal: Codable, Equatable {
        var from, to: Int
        var length: Double
    }
    struct Opening: Codable, Equatable {
        var offset, width, height, sill: Double?
    }

    /// Je Wand die Länge von Ecke zu Ecke.
    var walls: [Int: Double] = [:]
    var diagonal: Diagonal?
    var height: Double?
    var openings: [Int: Opening] = [:]
}

/// Grundriss, der die Lasermaße einhält und sich sonst nach dem Scan richtet.
struct AdjustedPlan: Equatable {
    var corners: [Vec]
    var height: Double
    var openings: [ScannedPlan.Opening]
    /// Je Wand die Unsicherheit der Länge in Metern (doppelte Standardabweichung, gilt also in rund 95 % der Fälle).
    var uncertainty: [Double]
    /// Alle Ecken, die der Scan als rechtwinklig sieht, sind es auch nach den Lasermaßen.
    var square: Bool
    var warnings: [String]
}

extension AdjustedPlan {
    /// Bis hierhin gilt eine Wand als genau genug für die Planung.
    static let goal = 0.01

    /// Annahmen über die Genauigkeit, jeweils als Standardabweichung.
    /// Die Werte für den Scan sind geschätzt und sollten an echten Räumen nachgestellt werden.
    private enum Sigma {
        static let laser = 0.002
        static func scan(_ length: Double) -> Double { 0.015 + 0.005 * length }
        /// Zuerst gelten rechte Winkel als exakt. Widersprechen die Lasermaße, dürfen sie leicht abweichen, wie in echten Häusern.
        static let exact = 1e-5
        static let rightAngle = 0.2 * Double.pi / 180
        static let otherAngle = 1.0 * Double.pi / 180
    }

    init(_ plan: ScannedPlan, _ m: Measurements) {
        let n = plan.corners.count, scanned = plan.corners.wallLengths
        let angles = plan.corners.indices.map { cornerAngle(plan.corners, $0) }
        let isRight = angles.map { abs(wrapped($0 - ($0 / (.pi / 2)).rounded() * .pi / 2)) < 4 * .pi / 180 }
        let nominal = zip(angles, isRight).map { $1 ? ($0 / (.pi / 2)).rounded() * .pi / 2 : $0 }

        func solve(rightAngle: Double) -> Solution {
            var o: [Observation] = []
            for i in 0..<n {
                o.append(m.walls[i].map { .distance(i, (i + 1) % n, $0, Sigma.laser) } ?? .distance(i, (i + 1) % n, scanned[i], plan.sigma?[i] ?? Sigma.scan(scanned[i])))
                o.append(.angle(i, nominal[i], isRight[i] ? rightAngle : Sigma.otherAngle))
            }
            if let d = m.diagonal { o.append(.distance(d.from, d.to, d.length, Sigma.laser)) }
            return adjust(plan.corners, o)
        }
        func misfit(_ p: [Vec]) -> Double {
            let d = p.wallLengths
            let walls = m.walls.map { abs(d[$0.key] - $0.value) }
            return max(walls.max() ?? 0, m.diagonal.map { abs((p[$0.from] - p[$0.to]).length - $0.length) } ?? 0)
        }

        let strict = solve(rightAngle: Sigma.exact), fits = misfit(strict.corners) <= 0.004
        let best = fits ? strict : solve(rightAngle: Sigma.rightAngle)
        square = fits
        corners = best.corners.aligned
        uncertainty = best.wallUncertainty
        height = m.height ?? plan.height
        var warnings: [String] = []

        let lengths = corners.wallLengths
        for i in 0..<n {
            guard let laser = m.walls[i] else { continue }
            if abs(laser - scanned[i]) > max(0.15, 0.05 * scanned[i]) {
                warnings.append("Wand \(i + 1): Laser \(meters(laser)), Scan \(meters(scanned[i])). Bitte prüfen, ob das Maß stimmt.")
            }
        }
        if misfit(corners) > 0.005 { warnings.append("Die Lasermaße passen nicht zusammen, es fehlen bis zu \(decimal(misfit(corners) * 100, digits: 1)) cm. Bitte nachmessen.") }
        let skew = { (i: Int) in abs(wrapped(cornerAngle(best.corners, i) - nominal[i])) * 180 / .pi }
        // Mit gemessener Diagonale ist eine schiefe Ecke bestätigt, sonst könnte es ein Tippfehler sein.
        if m.diagonal == nil, let i = (0..<n).filter({ isRight[$0] }).max(by: { skew($0) < skew($1) }), skew(i) > 0.5 {
            warnings.append("Nach den Lasermaßen wäre die Ecke zwischen Wand \((i + n - 1) % n + 1) und \(i + 1) um \(decimal(skew(i), digits: 1))° schief. Bitte nachmessen oder die Diagonale messen.")
        }
        if corners.selfIntersects { warnings.append("Mit diesen Maßen überschneiden sich Wände.") }

        // Öffnungen wandern mit ihrer Wand mit, gemessene Werte gehen vor.
        let ceiling = height
        let openings = plan.openings.enumerated().map { k, o in
            var r = o
            let given = m.openings[k], length = lengths[o.wall]
            let center = (o.offset + o.width / 2) * length / scanned[o.wall]
            r.width = min(given?.width ?? o.width, length)
            r.offset = given?.offset ?? center - r.width / 2
            r.sill = given?.sill ?? o.sill
            r.height = given?.height ?? o.height
            if given?.offset != nil, r.offset + r.width > length + 0.005 { warnings.append("\(o.kind.title) in Wand \(o.wall + 1) ragt über das Wandende hinaus.") }
            r.offset = max(0, min(r.offset, length - r.width))
            if r.sill + r.height > ceiling {
                if given?.height != nil || given?.sill != nil { warnings.append("\(o.kind.title) in Wand \(o.wall + 1) ist höher als der Raum.") }
                r.sill = min(r.sill, max(0, ceiling - 0.2))
                r.height = ceiling - r.sill
            }
            return r
        }
        for (k, o) in openings.enumerated() where openings[..<k].contains(where: { $0.overlaps(o) }) {
            warnings.append("In Wand \(o.wall + 1) überschneiden sich zwei Öffnungen.")
        }
        self.openings = openings
        self.warnings = warnings
    }

    /// Die Wand, deren Messung am meisten bringt. nil, wenn alle genau genug sind.
    func nextWall(_ m: Measurements) -> Int? {
        corners.indices.filter { m.walls[$0] == nil && uncertainty[$0] > Self.goal }.max { uncertainty[$0] < uncertainty[$1] }
    }
}

extension RawScan.Kind {
    var title: String {
        switch self {
        case .wall: "Wand"
        case .door: "Tür"
        case .window: "Fenster"
        case .passage: "Durchgang"
        }
    }
}

extension Array where Element == Vec {
    /// Längste Strecke zwischen zwei Ecken, die ganz im Raum verläuft. An ihr zeigt sich, ob die Ecken rechtwinklig sind.
    var controlDiagonal: (from: Int, to: Int)? {
        var best: (from: Int, to: Int)?, longest = 0.0
        for i in indices {
            for j in indices where j > i + 1 && !(i == 0 && j == count - 1) {
                let a = self[i], b = self[j], d = (a - b).length
                guard d > longest else { continue }
                let clear = (1..<50).allSatisfy { contains(a + (b - a) * (Double($0) / 50)) } && !indices.contains { segmentsCross(a, b, self[$0], at($0 + 1)) }
                if clear { best = (i, j); longest = d }
            }
        }
        return best
    }
}

// MARK: - Ausgleichsrechnung nach der Methode der kleinsten Quadrate

private enum Observation {
    /// Abstand zweier Ecken: Soll, Standardabweichung.
    case distance(Int, Int, Double, Double)
    /// Richtungsänderung an einer Ecke.
    case angle(Int, Double, Double)
}

private struct Solution {
    var corners: [Vec]
    var wallUncertainty: [Double]
}

/// Richtungsänderung von der ankommenden zur abgehenden Wand.
private func cornerAngle(_ p: [Vec], _ i: Int) -> Double {
    let a = p[i] - p.at(i - 1), b = p.at(i + 1) - p[i]
    return atan2(a.cross(b), a.dot(b))
}

private func adjust(_ start: [Vec], _ observations: [Observation]) -> Solution {
    var p = start
    let n = p.count, size = 2 * n

    /// Ableitung und Abweichung einer Beobachtung, gewichtet mit ihrer Genauigkeit.
    func row(_ o: Observation) -> (terms: [(Int, Double)], miss: Double) {
        func terms(_ parts: [(Int, Vec)], _ sigma: Double) -> [(Int, Double)] { parts.flatMap { [(2 * $0.0, $0.1.x / sigma), (2 * $0.0 + 1, $0.1.y / sigma)] } }
        switch o {
        case let .distance(i, j, value, sigma):
            let d = p[j] - p[i], u = d.unit
            return (terms([(i, u * -1), (j, u)], sigma), (value - d.length) / sigma)
        case let .angle(i, value, sigma):
            let a = p[i] - p.at(i - 1), b = p.at(i + 1) - p[i]
            let da = Vec(-a.y, a.x) * (1 / a.dot(a)), db = Vec(-b.y, b.x) * (1 / b.dot(b))
            return (terms([((i + n - 1) % n, da), (i, (da + db) * -1), ((i + 1) % n, db)], sigma), wrapped(value - cornerAngle(p, i)) / sigma)
        }
    }
    func normal() -> (matrix: [[Double]], right: [Double]) {
        var a = [[Double]](repeating: [Double](repeating: 0, count: size), count: size), g = [Double](repeating: 0, count: size)
        for o in observations {
            let r = row(o)
            for (i, x) in r.terms {
                g[i] += x * r.miss
                for (j, y) in r.terms { a[i][j] += x * y }
            }
        }
        // Lage und Drehung des ganzen Raums sind frei. Eine schwache Dämpfung legt sie fest, ohne das Ergebnis zu verschieben.
        for i in 0..<size { a[i][i] += 0.01 }
        return (a, g)
    }

    for _ in 0..<60 {
        let (a, g) = normal(), l = cholesky(a), step = solveCholesky(l, g)
        for i in 0..<n { p[i] = p[i] + Vec(step[2 * i], step[2 * i + 1]) }
        if step.allSatisfy({ abs($0) < 1e-8 }) { break }
    }
    let l = cholesky(normal().matrix)
    let uncertainty = (0..<n).map { i -> Double in
        var e = [Double](repeating: 0, count: size)
        for (k, v) in row(.distance(i, (i + 1) % n, 0, 1)).terms { e[k] += v }
        return 2 * sqrt(max(0, zip(e, solveCholesky(l, e)).reduce(0) { $0 + $1.0 * $1.1 }))
    }
    return Solution(corners: p, wallUncertainty: uncertainty)
}

func cholesky(_ a: [[Double]]) -> [[Double]] {
    var l = a
    for i in a.indices {
        for j in 0...i {
            var s = a[i][j]
            for k in 0..<j { s -= l[i][k] * l[j][k] }
            l[i][j] = i == j ? sqrt(max(s, 1e-12)) : s / l[j][j]
        }
    }
    return l
}

func solveCholesky(_ l: [[Double]], _ b: [Double]) -> [Double] {
    var x = b
    for i in b.indices {
        for k in 0..<i { x[i] -= l[i][k] * x[k] }
        x[i] /= l[i][i]
    }
    for i in b.indices.reversed() {
        for k in (i + 1)..<max(b.count, i + 1) { x[i] -= l[k][i] * x[k] }
        x[i] /= l[i][i]
    }
    return x
}

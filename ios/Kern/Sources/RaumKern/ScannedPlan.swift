import Foundation

/// Grundriss, wie ihn der Scan allein ergibt.
struct ScannedPlan: Codable, Equatable {
    struct Opening: Codable, Equatable {
        var kind: RawScan.Kind
        /// Index der Wand. Sie verläuft von corners[wall] zu corners[wall + 1].
        var wall: Int
        /// Abstand der linken Kante vom linken Wandende, von innen gesehen.
        var offset, width, height, sill: Double
    }

    /// Innenecken im Uhrzeigersinn.
    var corners: [Vec]
    var height: Double
    var openings: [Opening]
    /// Was der Mensch am Ergebnis prüfen sollte.
    var notes: [String]
    /// Je Wand die Standardabweichung ihrer Länge in Metern. nil: nur RoomPlan, dann gilt eine Schätzung.
    var sigma: [Double]?
}

enum ScanError: LocalizedError {
    case tooFewWalls, noOutline

    var errorDescription: String? {
        switch self {
        case .tooFewWalls: "Der Scan enthält weniger als drei Wände. Bitte den Raum einmal ganz abgehen."
        case .noOutline: "Aus den gescannten Wänden ergibt sich kein geschlossener Raum. Bitte neu scannen und dabei jede Ecke erfassen."
        }
    }
}

extension ScannedPlan {
    /// corners: genauere Ecken in der Reihenfolge von scan.corners. Ohne sie gelten die aus RoomPlan.
    init(_ scan: RawScan, corners better: [Vec]? = nil) throws {
        let walls = try scan.walls, outline = try traceOutline(walls)
        var notes: [String] = []
        if outline.patched { notes.append("Der Umriss hatte Lücken und wurde geschlossen. Bitte mit dem Raum vergleichen.") }
        let ignored = walls.count - outline.used
        if ignored > 0 { notes.append(ignored == 1 ? "Eine Wand gehört nicht zum Umriss und fehlt im Grundriss." : "\(ignored) Wände gehören nicht zum Umriss und fehlen im Grundriss.") }
        if walls.contains(where: \.curved) { notes.append("Der Raum hat eine gebogene Wand. Sie wird gerade dargestellt.") }

        // Am tiefsten Punkt einer Wand liegt der Boden. Der Median hält einzelne Ausreißer heraus.
        let floor = median(walls.map { $0.elevation - $0.height / 2 }), top = median(walls.map { $0.elevation + $0.height / 2 })
        let heights = walls.map(\.height)
        height = top - floor
        if heights.max()! - heights.min()! > 0.15 { notes.append("Die Wände sind verschieden hoch. Dachschrägen bitte im Raumplaner ergänzen.") }

        // Drehen, ausrichten und wie im Raumplaner mit der Ecke unten links beginnen.
        let rawCorners = better ?? outline.corners.fromLowerLeft, count = rawCorners.count
        if let better { corners = better.map { $0.rotated(outline.corners.straightening) }.aligned } else { corners = outline.corners.aligned.rotated(to: outline.corners.lowerLeft) }
        openings = []

        var dropped = 0
        // Türen und Fenster zuerst: RoomPlan meldet an derselben Stelle manchmal zusätzlich einen Durchgang.
        for s in scan.surfaces.filter({ $0.kind != .wall }).sorted(by: { ($0.kind == .passage ? 1 : 0, -$0.width) < ($1.kind == .passage ? 1 : 0, -$1.width) }) {
            let hits = (0..<count).compactMap { i -> (wall: Int, distance: Double, along: Double, length: Double)? in
                let a = rawCorners[i], d = rawCorners.at(i + 1) - a, u = d.unit, r = s.center - a
                guard abs(u.dot(s.direction.unit)) > cos(20 * .pi / 180), abs(u.cross(r)) < 0.4, u.dot(r) > 0, u.dot(r) < d.length else { return nil }
                return (i, abs(u.cross(r)), u.dot(r), d.length)
            }
            guard let hit = hits.min(by: { $0.distance < $1.distance }) else { dropped += 1; continue }
            let from = max(0, hit.along - s.width / 2), to = min(hit.length, hit.along + s.width / 2)
            var sill = max(0, s.elevation - s.height / 2 - floor), upper = min(height, s.elevation + s.height / 2 - floor)
            // Türen und Durchgänge reichen bis zum Boden, außer der Scan zeigt klar etwas anderes (Durchreiche).
            if s.kind == .door || sill < 0.15 { sill = 0 }
            upper = max(upper, sill)
            let o = Opening(kind: s.kind, wall: hit.wall, offset: from, width: to - from, height: upper - sill, sill: sill)
            let covered = openings.contains { $0.overlaps(o) }
            if covered && s.kind == .passage { continue }
            if covered || o.width < 0.2 || o.height < 0.2 { dropped += 1; continue }
            openings.append(o)
        }
        openings.sort { ($0.wall, $0.offset) < ($1.wall, $1.offset) }
        if dropped > 0 { notes.append(dropped == 1 ? "Eine Öffnung ließ sich keiner Wand zuordnen und fehlt." : "\(dropped) Öffnungen ließen sich keiner Wand zuordnen und fehlen.") }
        self.notes = notes
    }
}

extension RawScan {
    var walls: [Surface] {
        get throws {
            let walls = surfaces.filter { $0.kind == .wall && $0.width > 0.03 }
            guard walls.count >= 3 else { throw ScanError.tooFewWalls }
            return walls
        }
    }

    /// Ecken in der Reihenfolge von ScannedPlan, aber in den Koordinaten des Scans und der Punktwolke.
    var corners: [Vec] { get throws { try traceOutline(walls).corners.fromLowerLeft } }

    /// Höhe des Bodens in den Koordinaten des Scans.
    var floor: Double { get throws { median(try walls.map { $0.elevation - $0.height / 2 }) } }
}

private extension Array where Element == Vec {
    /// Index der Ecke, die im ausgerichteten Grundriss unten links liegt.
    var lowerLeft: Int {
        let s = aligned
        return s.indices.min { s[$0].x + s[$0].y < s[$1].x + s[$1].y - 1e-6 }!
    }
    var fromLowerLeft: [Vec] { rotated(to: lowerLeft) }
    func rotated(to first: Int) -> [Vec] { Array(self[first...] + self[..<first]) }
}

extension ScannedPlan.Opening {
    func overlaps(_ o: ScannedPlan.Opening) -> Bool {
        wall == o.wall && offset < o.offset + o.width && o.offset < offset + width && sill < o.sill + o.height && o.sill < sill + height
    }
}

func median(_ values: [Double]) -> Double {
    let s = values.sorted(), m = s.count / 2
    return s.count % 2 == 1 ? s[m] : (s[m - 1] + s[m]) / 2
}

/// Verbindet einzelne Wände zu einem geschlossenen Umriss im Uhrzeigersinn.
private func traceOutline(_ surfaces: [RawScan.Surface]) throws -> (corners: [Vec], used: Int, patched: Bool) {
    let walls = surfaces.map { ($0.center - $0.direction.unit * ($0.width / 2), $0.center + $0.direction.unit * ($0.width / 2)) }
    // Wandende e gehört zu Wand e / 2; e ^ 1 ist das andere Ende derselben Wand.
    let ends = walls.flatMap { [$0.0, $0.1] }
    var partner = [Int?](repeating: nil, count: ends.count)

    /// Läuft vom freien Ende e die Wandkette entlang bis zu ihrem anderen freien Ende.
    func chain(from e: Int) -> (end: Int, walls: Int) {
        var at = e ^ 1, n = 1
        while let next = partner[at] { at = next ^ 1; n += 1 }
        return (at, n)
    }
    func loops() -> [[Int]] {
        var seen = Set<Int>(), found: [[Int]] = []
        for start in walls.indices where !seen.contains(start) {
            var path: [Int] = [], e = start * 2
            while true {
                path.append(e)
                seen.insert(e / 2)
                guard let next = partner[e ^ 1] else { path = []; break }
                if next == start * 2 { break }
                e = next
            }
            if !path.isEmpty { found.append(path) }
        }
        return found
    }
    /// Verbindet das nächstgelegene Paar freier Enden.
    func join(within limit: Double) -> Bool {
        let free = ends.indices.filter { partner[$0] == nil }
        var best: (Int, Int, Double)?
        for (k, a) in free.enumerated() {
            for b in free[(k + 1)...] where a / 2 != b / 2 {
                let d = (ends[a] - ends[b]).length
                guard d <= limit, d < best?.2 ?? .infinity else { continue }
                let c = chain(from: a)
                if c.end == b && c.walls < 3 { continue }
                best = (a, b, d)
            }
        }
        guard let (a, b, _) = best else { return false }
        partner[a] = b
        partner[b] = a
        return true
    }
    let total = walls.reduce(0) { $0 + ($1.1 - $1.0).length }
    /// Ein Pfeiler mitten im Raum ist auch geschlossen, macht aber nur einen kleinen Teil der Wandlänge aus.
    func room(share: Double) -> [Int]? {
        loops().map { path in (path, path.reduce(0) { $0 + (ends[$1] - ends[$1 ^ 1]).length }) }
            .filter { $0.1 >= total * share }.max { $0.1 < $1.1 }?.0
    }

    while join(within: 0.5) {}
    var path = room(share: 0.5), patched = false
    if path == nil {
        patched = true
        while path == nil, join(within: .infinity) { path = room(share: 0.5) }
        path = path ?? room(share: 0)
    }
    guard let path else { throw ScanError.noOutline }

    var corners: [Vec] = []
    for (k, e) in path.enumerated() {
        let next = path[(k + 1) % path.count], p = ends[e ^ 1], q = ends[next]
        let u = (p - ends[e]).unit, v = (ends[next ^ 1] - q).unit, sine = u.cross(v), gap = (p - q).length
        if abs(sine) > sin(15 * .pi / 180) {
            let x = p + u * ((q - p).cross(v) / sine)
            if max((x - p).length, (x - q).length) < max(0.3, gap * 1.5) { corners.append(x); continue }
        } else if gap < 0.03 {
            corners.append((p + q) * 0.5)
            continue
        }
        corners += [p, q]
    }
    // Doppelte Ecken und solche mitten in einer geraden Wand entfernen.
    var i = 0
    while corners.count > 3, i < corners.count {
        let a = corners.at(i - 1), b = corners[i], c = corners.at(i + 1)
        let flat = abs((c - a).unit.cross(b - a)) < 0.015 && (b - a).dot(c - b) > 0
        if (c - b).length < 0.01 || flat { corners.remove(at: i); i = max(0, i - 1) } else { i += 1 }
    }
    if corners.signedArea > 0 { corners.reverse() }
    guard corners.count >= 3, abs(corners.signedArea) > 0.2, !corners.selfIntersects else { throw ScanError.noOutline }
    return (corners, path.count, patched)
}

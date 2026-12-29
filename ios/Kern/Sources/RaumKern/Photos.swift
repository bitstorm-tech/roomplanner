import Foundation
import simd

/// Fläche, die ein Foto zeigt. Wände und Öffnungen wie in ScannedPlan, gezählt ab 0.
enum PhotoSurface: Hashable {
    case floor, ceiling, wall(Int), opening(Int)
}

extension PhotoSurface: RawRepresentable, Codable {
    /// In Dateien zählen Wände und Öffnungen ab 1.
    var rawValue: String {
        switch self {
        case .floor: "floor"
        case .ceiling: "ceiling"
        case let .wall(i): "wall\(i + 1)"
        case let .opening(i): "opening\(i + 1)"
        }
    }

    init?(rawValue s: String) {
        func number(after prefix: String) -> Int? { s.hasPrefix(prefix) ? Int(s.dropFirst(prefix.count)).flatMap { $0 >= 1 ? $0 - 1 : nil } : nil }
        if s == "floor" { self = .floor } else if s == "ceiling" { self = .ceiling }
        else if let i = number(after: "wall") { self = .wall(i) } else if let i = number(after: "opening") { self = .opening(i) }
        else { return nil }
    }
}

/// Ein gespeichertes Foto. Das Bild liegt daneben als Datei.
struct ScanPhoto: Codable, Equatable, Identifiable {
    var id = UUID()
    var surfaces: [PhotoSurface]
    /// Koordinaten des Scans. nil bei Fotos, die nicht während des Scans entstanden sind.
    var camera: PhotoCamera?
    /// Geschätzte Bewegungsunschärfe in Bildpunkten.
    var blur = 0.0
}

/// Sammelt während des Scans Ansichten, die sich voneinander unterscheiden, und tauscht unscharfe gegen schärfere.
struct PhotoPool {
    struct Shot: Equatable { var id: Int; var camera: PhotoCamera; var blur: Double }

    /// Mehr Unschärfe taugt nicht, um Oberflächen zu erkennen.
    static let maxBlur = 8.0

    private(set) var shots: [Shot] = []
    private let limit: Int
    private var next = 0

    init(limit: Int = 120) { self.limit = limit }

    /// Lohnt sich das Bild? Dann id zum Speichern und das dadurch überflüssige Bild.
    mutating func offer(_ camera: PhotoCamera, blur: Double) -> (id: Int, dropped: Int?)? {
        guard blur <= Self.maxBlur else { return nil }
        let near = shots.indices.filter { Self.distance(shots[$0].camera, camera) < 1 }.min { Self.distance(shots[$0].camera, camera) < Self.distance(shots[$1].camera, camera) }
        if let near, blur > shots[near].blur * 0.7 { return nil }
        let id = next
        next += 1
        var dropped = near.map { shots.remove(at: $0).id }
        shots.append(Shot(id: id, camera: camera, blur: blur))
        if shots.count > limit { dropped = thin() }
        return dropped == id ? nil : (id, dropped)
    }

    /// Entfernt eines der beiden ähnlichsten Bilder.
    private mutating func thin() -> Int {
        var closest = (0, 1), least = Double.infinity
        for a in shots.indices {
            for b in (a + 1)..<max(a + 1, shots.count) {
                let d = Self.distance(shots[a].camera, shots[b].camera)
                if d < least { least = d; closest = (a, b) }
            }
        }
        return shots.remove(at: shots[closest.0].blur > shots[closest.1].blur ? closest.0 : closest.1).id
    }

    /// Unter 1 zeigen beide fast dasselbe: weniger als 40 cm und 20° auseinander.
    private static func distance(_ a: PhotoCamera, _ b: PhotoCamera) -> Double {
        max(simd_distance(a.position, b.position) / 0.4, acos(max(-1, min(1, simd_dot(a.forward, b.forward)))) / (20 * .pi / 180))
    }
}

/// Die Flächen eines Raums als Punktraster in den Koordinaten des Scans. Daran misst sich, was ein Foto zeigt.
struct SurfaceGrid {
    private struct Patch { var surface: PhotoSurface; var points: [SIMD3<Double>]; var normal: SIMD3<Double> }
    private let patches: [Patch]
    private let corners: [Vec]

    /// Ab dieser Güte erkennt man an einer Stelle Material und Muster.
    private static let good = 0.2

    init(_ raw: RawScan) throws {
        let corners = try raw.corners, floor = try raw.floor, plan = try ScannedPlan(raw)
        self.corners = corners
        var all: [Patch] = []

        let xs = corners.map(\.x), ys = corners.map(\.y), width = xs.max()! - xs.min()!, depth = ys.max()! - ys.min()!
        let step = max(0.1, min(0.4, min(width, depth) / 6))
        var inside: [Vec] = []
        for x in stride(from: xs.min()! + step / 2, to: xs.max()!, by: step) {
            for y in stride(from: ys.min()! + step / 2, to: ys.max()!, by: step) where corners.contains(Vec(x, y)) { inside.append(Vec(x, y)) }
        }
        all.append(Patch(surface: .floor, points: inside.map { SIMD3($0.x, $0.y, floor) }, normal: SIMD3(0, 0, 1)))
        all.append(Patch(surface: .ceiling, points: inside.map { SIMD3($0.x, $0.y, floor + plan.height) }, normal: SIMD3(0, 0, -1)))

        /// Raster über ein Rechteck einer Wand.
        func grid(_ wall: Int, _ from: Double, _ to: Double, _ bottom: Double, _ top: Double, skip: [ScannedPlan.Opening] = []) -> [SIMD3<Double>] {
            let a = corners[wall], u = (corners.at(wall + 1) - a).unit, columns = max(3, Int((to - from) / 0.25)), rows = max(3, Int((top - bottom) / 0.25))
            var points: [SIMD3<Double>] = []
            for i in 0..<columns {
                for j in 0..<rows {
                    let s = from + (to - from) * (Double(i) + 0.5) / Double(columns), h = bottom + (top - bottom) * (Double(j) + 0.5) / Double(rows)
                    if skip.contains(where: { s > $0.offset && s < $0.offset + $0.width && h > $0.sill && h < $0.sill + $0.height }) { continue }
                    let p = a + u * s
                    points.append(SIMD3(p.x, p.y, floor + h))
                }
            }
            return points
        }
        func inward(_ wall: Int) -> SIMD3<Double> { let u = (corners.at(wall + 1) - corners[wall]).unit; return SIMD3(u.y, -u.x, 0) }
        let lengths = corners.wallLengths
        for i in corners.indices {
            all.append(Patch(surface: .wall(i), points: grid(i, 0, lengths[i], 0, plan.height, skip: plan.openings.filter { $0.wall == i }), normal: inward(i)))
        }
        for (k, o) in plan.openings.enumerated() {
            all.append(Patch(surface: .opening(k), points: grid(o.wall, o.offset, o.offset + o.width, o.sill, o.sill + o.height), normal: inward(o.wall)))
        }
        // Eine Wand kann ganz aus einer Tür bestehen.
        patches = all.filter { !$0.points.isEmpty }
    }

    var surfaces: [PhotoSurface] { patches.map(\.surface) }

    /// Wie gut das Foto jeden Punkt einer Fläche zeigt, 0 bis 1.
    private func quality(_ c: PhotoCamera, blur: Double, _ patch: Patch) -> [Double] {
        let eye = Vec(c.position.x, c.position.y), sharp = 1 / (1 + blur / 6)
        return patch.points.map { p in
            let d = c.position - p, distance = simd_length(d), cosine = simd_dot(patch.normal, d) / distance
            guard cosine > 0.15, let at = c.project(p), at.x > c.size.x * 0.02, at.x < c.size.x * 0.98, at.y > c.size.y * 0.02, at.y < c.size.y * 0.98 else { return 0 }
            // Knapp vor der Fläche enden, damit die eigene Wand nicht im Weg ist. Möbel kennt die Rechnung nicht.
            let near = p + patch.normal * 0.02
            for i in corners.indices where segmentsCross(eye, Vec(near.x, near.y), corners[i], corners.at(i + 1)) { return 0 }
            // 600 Bildpunkte je Meter zeigen auch Fugen und Maserung.
            return min(1, c.focal.x * cosine / distance / 600) * sharp
        }
    }

    private func mean(_ v: [Double]) -> Double { v.reduce(0, +) / Double(v.count) }

    /// Wählt wenige Fotos, die zusammen alles möglichst gut zeigen, und nennt zu jedem die gezeigten Flächen.
    func choose(_ shots: [PhotoPool.Shot], limit: Int = 24) -> [(id: Int, surfaces: [PhotoSurface])] {
        let seen = shots.map { s in patches.map { quality(s.camera, blur: s.blur, $0) } }
        var best = patches.map { [Double](repeating: 0, count: $0.points.count) }, chosen: [Int] = []
        while chosen.count < limit {
            let gains = seen.indices.map { k in chosen.contains(k) ? 0 : patches.indices.reduce(0) { sum, s in sum + mean(zip(seen[k][s], best[s]).map { max(0, $0 - $1) }) } }
            guard let k = gains.indices.max(by: { gains[$0] < gains[$1] }), gains[k] > 0.04 else { break }
            chosen.append(k)
            for s in patches.indices { best[s] = zip(best[s], seen[k][s]).map(max) }
        }
        var shown = Dictionary(uniqueKeysWithValues: chosen.map { k in (k, Set(patches.indices.filter { s in share(seen[k][s]) >= 0.35 })) })
        // Große Flächen passen oft auf kein Bild ganz, dann zählt das beste.
        for s in patches.indices {
            if let k = chosen.max(by: { mean(seen[$0][s]) < mean(seen[$1][s]) }), share(seen[k][s]) > 0.1 { shown[k]!.insert(s) }
        }
        return chosen.compactMap { k in shown[k]!.isEmpty ? nil : (shots[k].id, shown[k]!.sorted().map { patches[$0].surface }) }
    }

    /// Flächen, von denen die Fotos zu wenig zeigen. Von Hand zugeordnete Fotos zählen immer.
    func gaps(_ photos: [ScanPhoto]) -> [PhotoSurface] {
        let manual = Set(photos.filter { $0.camera == nil }.flatMap(\.surfaces))
        return patches.compactMap { patch in
            if manual.contains(patch.surface) { return nil }
            var best = [Double](repeating: 0, count: patch.points.count)
            for photo in photos { if let c = photo.camera { best = zip(best, quality(c, blur: photo.blur, patch)).map(max) } }
            return share(best) >= 0.6 ? nil : patch.surface
        }
    }

    private func share(_ v: [Double]) -> Double { Double(v.filter { $0 >= Self.good }.count) / Double(v.count) }
}

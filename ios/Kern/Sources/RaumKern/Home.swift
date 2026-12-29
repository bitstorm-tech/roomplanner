import Foundation
import simd

/// Mehrere Räume aus einer durchgehenden Aufnahme. Weil das iPhone dabei seine Lage kennt, steht auch fest, wie sie zueinander liegen.
struct Home: Codable, Equatable, Identifiable {
    /// Lage eines Raums: Koordinaten seines Scans um turn (Bogenmaß) drehen, dann verschieben.
    struct Place: Codable, Equatable {
        var room: UUID
        var turn = 0.0
        var shift = Vec(0, 0)
        /// Verschiebung in der Höhe.
        var rise = 0.0

        func apply(_ p: Vec) -> Vec { p.rotated(turn) + shift }
    }

    var id = UUID()
    var date = Date()
    var name: String
    var places: [Place] = []
}

extension Home {
    /// Legt die Räume neu aneinander. faces in der Reihenfolge von places, nil für Räume ohne Punktwolke.
    mutating func align(_ faces: [Alignment.Faces?]) {
        let known = faces.indices.filter { faces[$0] != nil }, moves = Alignment(rooms: known.map { faces[$0]! }).moves
        for (k, i) in known.enumerated() {
            let c = faces[i]!.camera, m = moves[k], middle = Vec(c.x, c.y)
            // Senkrecht hält das iPhone selbst, übrig bleibt die Drehung im Grundriss.
            places[i].turn = m.turn.z
            places[i].shift = middle - middle.rotated(m.turn.z) + Vec(m.shift.x, m.shift.y)
            places[i].rise = m.shift.z
        }
        // Ein Raum ohne Messpunkte verschiebt sich wie der vorige.
        for i in faces.indices where faces[i] == nil && i > 0 { places[i].turn = places[i - 1].turn; places[i].shift = places[i - 1].shift; places[i].rise = places[i - 1].rise }
    }
}

/// Inhalt von wohnung.json für den Befehl import_home im Raumplaner.
struct HomeFile: Codable, Equatable {
    struct Room: Codable, Equatable {
        /// Lage im gemeinsamen Grundriss: Ecken aus scan um angle (Bogenmaß) drehen, dann um at verschieben.
        var at: [Double]
        var angle: Double
        /// Höhe des Fußbodens. Der Nullpunkt ist beliebig.
        var floor: Double
        var scan: ScanFile
    }

    var format = "raumplaner-wohnung"
    var version = 1
    var name: String
    var rooms: [Room]

    init(_ home: Home, _ records: [ScanRecord]) throws {
        let name = home.name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.name = name.isEmpty ? "Gescannte Wohnung" : String(name.prefix(80))
        rooms = try zip(home.places, records).map { place, record in
            let move = PlanMove(record.adjusted.corners, onto: try record.scanCorners.map(place.apply)), zero = move.apply(Vec(0, 0))
            func rounded(_ v: Double, _ k: Double) -> Double { (v * k).rounded() / k }
            return Room(at: [rounded(zero.x, 1e4), rounded(zero.y, 1e4)], angle: rounded(move.angle, 1e6), floor: rounded(try record.raw.floor + place.rise, 1e4), scan: ScanFile(record))
        }
    }

    /// Ecken jedes Raums im gemeinsamen Grundriss, gerade gedreht.
    var outlines: [[Vec]] {
        let placed = rooms.map { r in r.scan.corners.map { Vec($0[0], $0[1]).rotated(r.angle) + Vec(r.at[0], r.at[1]) } }
        guard let largest = placed.max(by: { abs($0.signedArea) < abs($1.signedArea) }) else { return [] }
        let turn = largest.straightening
        return placed.map { $0.map { $0.rotated(turn) } }
    }
}

/// Merkt, wenn das iPhone zwischen zwei Räumen seine Lage verliert. Danach passt der nächste Raum nicht mehr zu den vorigen.
struct TrackingWatch {
    enum State {
        case known
        /// Lage gerade ungenau, etwa bei schneller Bewegung.
        case limited
        /// Fängt von vorn an.
        case starting
        /// Sucht nach einer Unterbrechung seine frühere Lage.
        case searching
    }

    private(set) var lost = false
    private var last: (time: Double, position: SIMD3<Double>, forward: SIMD3<Double>)?
    private var startingSince: Double?

    mutating func see(_ state: State, time: Double, position: SIMD3<Double>, forward: SIMD3<Double>) {
        guard let last else {
            if state == .known { self.last = (time, position, forward) }
            return
        }
        if state != .starting { startingSince = nil }
        switch state {
        case .searching: lost = true
        case .starting:
            // Beim Beginn des nächsten Raums kann das kurz aufblitzen, ein echter Neustart dauert länger.
            startingSince = startingSince ?? time
            if time - startingSince! > 0.7 { lost = true }
        case .limited: break
        case .known:
            let gap = max(0, time - last.time), turn = acos(max(-1, min(1, simd_dot(forward, last.forward))))
            if gap > 20 || simd_distance(position, last.position) > 0.4 + 2 * gap || turn > 0.6 + 4 * gap { lost = true }
            self.last = (time, position, forward)
        }
    }
}

import Foundation

extension RawScan {
    /// L-förmiger Raum mit typischen Fehlern eines Scans, zum Ausprobieren ohne LiDAR und für die Tests.
    static var example: RawScan {
        // Echte Ecken im Uhrzeigersinn, der Scan liegt schräg im Koordinatensystem und ist etwas zu klein.
        let truth = [Vec(0, 0), Vec(0, 4.2), Vec(3.1, 4.2), Vec(3.1, 2.7), Vec(5, 2.7), Vec(5, 0)]
        let off = [Vec(0.02, 0.01), Vec(0.01, -0.03), Vec(-0.02, -0.02), Vec(-0.01, 0.01), Vec(-0.04, 0), Vec(-0.03, 0.02)]
        let turn = 0.4, floor = -1.35
        let seen = zip(truth, off).map { ($0 + $1).rotated(turn) }

        func surface(_ kind: Kind, wall: Int, from: Double, width: Double, bottom: Double, height: Double) -> Surface {
            let u = (seen.at(wall + 1) - seen[wall]).unit
            return Surface(kind: kind, center: seen[wall] + u * (from + width / 2), elevation: floor + bottom + height / 2, direction: u, width: width, height: height)
        }
        let walls = seen.indices.map { surface(.wall, wall: $0, from: 0, width: seen.wallLengths[$0], bottom: 0, height: 2.48) }
        return RawScan(surfaces: walls + [
            surface(.window, wall: 0, from: 1.3, width: 1.38, bottom: 0.88, height: 1.33),
            surface(.door, wall: 5, from: 0.5, width: 0.87, bottom: 0.01, height: 2.02),
            surface(.passage, wall: 5, from: 0.48, width: 0.9, bottom: 0, height: 2.05),
            surface(.window, wall: 4, from: 0.6, width: 1.1, bottom: 0.9, height: 1.3),
        ])
    }
    /// Flur mit Bad und Zimmer aus einer Aufnahme, die schräg im Koordinatensystem liegt.
    static var exampleHome: [(name: String, raw: RawScan)] {
        let turn = 0.3, floor = -1.3, height = 2.4
        typealias Hole = (kind: Kind, at: Vec, along: Vec, width: Double, sill: Double, height: Double)
        func room(_ c: [Vec], _ holes: [Hole]) -> RawScan {
            let walls = c.indices.map { i in Surface(kind: .wall, center: ((c[i] + c.at(i + 1)) * 0.5).rotated(turn), elevation: floor + height / 2, direction: (c.at(i + 1) - c[i]).rotated(turn), width: (c.at(i + 1) - c[i]).length, height: height) }
            return RawScan(surfaces: walls + holes.map { Surface(kind: $0.kind, center: $0.at.rotated(turn), elevation: floor + $0.sill + $0.height / 2, direction: $0.along.rotated(turn), width: $0.width, height: $0.height) })
        }
        let x = Vec(1, 0), y = Vec(0, 1)
        return [
            ("Flur", room([Vec(0, 0), Vec(0, 1.2), Vec(5, 1.2), Vec(5, 0)], [(.passage, Vec(1.2, 1.2), x, 0.8, 0, 2.02), (.passage, Vec(3.6, 1.2), x, 0.9, 0, 2.02), (.door, Vec(0, 0.6), y, 0.95, 0, 2.05)])),
            ("Bad", room([Vec(0, 1.32), Vec(0, 3.4), Vec(2, 3.4), Vec(2, 1.32)], [(.door, Vec(1.21, 1.32), x, 0.78, 0, 2.0), (.window, Vec(1, 3.4), x, 0.8, 1.1, 0.9)])),
            ("Zimmer", room([Vec(2.12, 1.32), Vec(2.12, 5), Vec(5, 5), Vec(5, 1.32)], [(.door, Vec(3.6, 1.32), x, 0.88, 0, 2.0), (.window, Vec(3.5, 5), x, 1.6, 0.9, 1.3)])),
        ]
    }
}

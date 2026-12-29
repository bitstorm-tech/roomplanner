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
}

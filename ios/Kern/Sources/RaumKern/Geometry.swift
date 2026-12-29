import Foundation

/// Punkt oder Richtung im Grundriss, in Metern: x nach rechts, y nach oben.
struct Vec: Codable, Hashable {
    var x, y: Double

    init(_ x: Double, _ y: Double) { self.x = x; self.y = y }

    static func + (a: Vec, b: Vec) -> Vec { Vec(a.x + b.x, a.y + b.y) }
    static func - (a: Vec, b: Vec) -> Vec { Vec(a.x - b.x, a.y - b.y) }
    static func * (a: Vec, k: Double) -> Vec { Vec(a.x * k, a.y * k) }

    var length: Double { hypot(x, y) }
    var unit: Vec { length > 0 ? self * (1 / length) : Vec(1, 0) }
    var angle: Double { atan2(y, x) }
    func dot(_ b: Vec) -> Double { x * b.x + y * b.y }
    func cross(_ b: Vec) -> Double { x * b.y - y * b.x }
    func rotated(_ r: Double) -> Vec { Vec(x * cos(r) - y * sin(r), x * sin(r) + y * cos(r)) }
}

/// Winkel in den Bereich -π bis π bringen.
func wrapped(_ angle: Double) -> Double { atan2(sin(angle), cos(angle)) }

extension Array where Element == Vec {
    /// Nachbarecke, am Ende geht es von vorn los.
    func at(_ i: Int) -> Vec { self[((i % count) + count) % count] }

    /// Positiv bei Lauf gegen den Uhrzeigersinn.
    var signedArea: Double { indices.reduce(0) { $0 + self[$1].cross(at($1 + 1)) } / 2 }

    var wallLengths: [Double] { indices.map { (at($0 + 1) - self[$0]).length } }

    var selfIntersects: Bool {
        for i in indices {
            for j in indices where j > i + 1 && !(i == 0 && j == count - 1) && segmentsCross(self[i], at(i + 1), self[j], at(j + 1)) { return true }
        }
        return false
    }

    func contains(_ p: Vec) -> Bool {
        var inside = false
        for i in indices {
            let a = self[i], b = at(i + 1)
            if (a.y > p.y) != (b.y > p.y), p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x { inside.toggle() }
        }
        return inside
    }

    /// Kleinste Drehung, nach der die längste Wand gerade liegt.
    var straightening: Double {
        guard let longest = indices.max(by: { wallLengths[$0] < wallLengths[$1] }) else { return 0 }
        let angle = (at(longest + 1) - self[longest]).angle, quarter = Double.pi / 2
        return (angle / quarter).rounded() * quarter - angle
    }

    /// Dreht den Umriss so wenig wie möglich, bis die längste Wand gerade liegt, und schiebt ihn an den Ursprung.
    var aligned: [Vec] {
        guard !isEmpty else { return self }
        let turn = straightening, turned = map { $0.rotated(turn) }
        let origin = Vec(turned.map(\.x).min()!, turned.map(\.y).min()!)
        return turned.map { $0 - origin }
    }
}

func segmentsCross(_ a: Vec, _ b: Vec, _ c: Vec, _ d: Vec) -> Bool {
    func side(_ p: Vec, _ q: Vec, _ r: Vec) -> Double {
        let v = (q - p).cross(r - p)
        return abs(v) < 1e-7 ? 0 : (v < 0 ? -1 : 1)
    }
    return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
}

/// "4,12 m"
func meters(_ v: Double, digits: Int = 2) -> String { decimal(v, digits: digits) + " m" }

func decimal(_ v: Double, digits: Int) -> String {
    String(format: "%.\(digits)f", v).replacingOccurrences(of: ".", with: ",")
}

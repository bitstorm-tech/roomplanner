import Foundation
import simd

/// Lage und Optik der Kamera zu einem Foto. Damit lässt sich jeder Bildpunkt einer Stelle im Raum zuordnen.
/// Koordinaten wie in RawScan: x und y im Grundriss, z ist die Höhe.
struct PhotoCamera: Codable, Equatable {
    var position: SIMD3<Double>
    /// Richtungen, in die das Bild nach rechts und nach unten läuft.
    var right, down: SIMD3<Double>
    /// Brennweite und Bildmitte in Bildpunkten.
    var focal, center: SIMD2<Double>
    /// Breite und Höhe in Bildpunkten.
    var size: SIMD2<Double>

    var forward: SIMD3<Double> { simd_cross(right, down) }

    /// Bildpunkt einer Stelle im Raum. nil hinter der Kamera.
    func project(_ p: SIMD3<Double>) -> SIMD2<Double>? {
        let d = p - position, depth = simd_dot(d, forward)
        guard depth > 0.05 else { return nil }
        return SIMD2(simd_dot(d, right), simd_dot(d, down)) / depth * focal + center
    }

    /// Vierteldrehungen im Uhrzeigersinn, nach denen im Bild oben auch im Raum oben ist.
    var turnsToUpright: Int {
        // So weit zeigt der untere Bildrand nach jeder Drehung nach oben.
        let rise = [down.z, right.z, -down.z, -right.z]
        return rise.indices.min { rise[$0] < rise[$1] }!
    }

    /// Dieselbe Kamera, nachdem das Bild um Vierteldrehungen im Uhrzeigersinn gedreht wurde.
    func turned(_ turns: Int) -> PhotoCamera {
        var c = self
        for _ in 0..<((turns % 4 + 4) % 4) {
            c = PhotoCamera(position: c.position, right: -c.down, down: c.right, focal: SIMD2(c.focal.y, c.focal.x),
                            center: SIMD2(c.size.y - 1 - c.center.y, c.center.x), size: SIMD2(c.size.y, c.size.x))
        }
        return c
    }

    func scaled(_ s: Double) -> PhotoCamera {
        var c = self
        c.focal *= s
        c.center = (center + 0.5) * s - 0.5
        c.size = SIMD2((size.x * s).rounded(), (size.y * s).rounded())
        return c
    }

    /// Geschätzte Bewegungsunschärfe in Bildpunkten, wenn die Kamera in seconds von previous hierher kam.
    func blur(since previous: PhotoCamera, seconds: Double, exposure: Double) -> Double {
        guard seconds > 0 else { return .infinity }
        let cosine = min(simd_dot(forward, previous.forward), simd_dot(right, previous.right)), turn = acos(max(-1, min(1, cosine)))
        // Seitliche Bewegung wirkt umso stärker, je näher die Wand ist. 1,5 m sind in Räumen üblich.
        return (turn + simd_distance(position, previous.position) / 1.5) / seconds * exposure * focal.x
    }
}

extension PhotoCamera {
    /// intrinsics und transform wie von ARKit, passend zum ungedrehten Kamerabild.
    init(intrinsics k: simd_float3x3, size: SIMD2<Double>, transform t: simd_float4x4) {
        func plan(_ v: SIMD4<Float>) -> SIMD3<Double> { SIMD3(Double(v.x), -Double(v.z), Double(v.y)) }
        self.init(position: plan(t.columns.3), right: plan(t.columns.0), down: -plan(t.columns.1),
                  focal: SIMD2(Double(k[0][0]), Double(k[1][1])), center: SIMD2(Double(k[2][0]), Double(k[2][1])), size: size)
    }
}

/// Drehung und Verschiebung im Grundriss.
struct PlanMove {
    let angle: Double, from, to: Vec

    /// Bringt a möglichst genau auf b. Beide enthalten dieselben Ecken in derselben Reihenfolge.
    init(_ a: [Vec], onto b: [Vec]) {
        let n = Double(a.count)
        from = a.reduce(Vec(0, 0), +) * (1 / n)
        to = b.reduce(Vec(0, 0), +) * (1 / n)
        var sine = 0.0, cosine = 0.0
        for (p, q) in zip(a, b) { sine += (p - from).cross(q - to); cosine += (p - from).dot(q - to) }
        angle = atan2(sine, cosine)
    }

    func apply(_ p: Vec) -> Vec { (p - from).rotated(angle) + to }

    /// Kamera in den Koordinaten des Grundrisses, mit der Höhe über dem Boden.
    func apply(_ c: PhotoCamera, floor: Double) -> PhotoCamera {
        func turn(_ v: SIMD3<Double>) -> SIMD3<Double> { let t = Vec(v.x, v.y).rotated(angle); return SIMD3(t.x, t.y, v.z) }
        var m = c
        let p = apply(Vec(c.position.x, c.position.y))
        m.position = SIMD3(p.x, p.y, c.position.z - floor)
        m.right = turn(c.right)
        m.down = turn(c.down)
        return m
    }
}

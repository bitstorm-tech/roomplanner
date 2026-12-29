import Foundation
import simd

/// Punktwolke eines Raums. Punkte im selben Würfel des Rasters werden zu einem gemittelten Punkt zusammengefasst.
/// Der Speicherbedarf hängt deshalb von der Größe des Raums ab, kaum von der Dauer des Scans.
///
/// Koordinaten wie in RawScan: x und y im Grundriss, z ist die Höhe.
struct PointCloud {
    struct Point: Equatable {
        var position: SIMD3<Float>
        /// So oft wurde die Stelle gemessen.
        var hits: UInt16
    }

    /// Höchstens so viele Punkte bleiben erhalten. Das begrenzt die Datei auf 42 MB.
    static let limit = 3_000_000

    /// Kantenlänge des Rasters in Metern. Wird es zu voll, verdoppelt sie sich.
    private(set) var spacing: Float
    private let limit: Int
    private var cells: [UInt64: Point] = [:]

    init(spacing: Float = 0.01, limit: Int = PointCloud.limit) {
        self.spacing = spacing
        self.limit = limit
    }

    var count: Int { cells.count }
    var points: some Collection<Point> { cells.values }

    mutating func add(_ p: SIMD3<Float>) {
        add(Point(position: p, hits: 1))
    }

    mutating func add(_ p: Point) {
        insert(p)
        while cells.count > limit { coarsen() }
    }

    mutating func insert(_ new: Point) {
        guard let key = key(new.position) else { return }
        cells[key, default: Point(position: .zero, hits: 0)].merge(new)
    }

    private mutating func coarsen() {
        let old = cells
        spacing *= 2
        cells = Dictionary(minimumCapacity: old.count / 3)
        for p in old.values { insert(p) }
    }

    /// Je Achse 21 Bit. nil für unbrauchbare Werte.
    private func key(_ p: SIMD3<Float>) -> UInt64? {
        let cell = (p / spacing).rounded(.down) + 1_048_576
        // Vergleiche mit NaN sind immer falsch.
        guard all(cell .>= 0), all(cell .< 2_097_152) else { return nil }
        return UInt64(cell.x) << 42 | UInt64(cell.y) << 21 | UInt64(cell.z)
    }
}

private extension PointCloud.Point {
    mutating func merge(_ other: Self) {
        let total = Int(hits) + Int(other.hits)
        position += (other.position - position) * (Float(other.hits) / Float(total))
        hits = UInt16(min(total, Int(UInt16.max)))
    }
}

// MARK: Tiefenbilder

/// Lage und Optik der Kamera zu einem Tiefenbild.
struct DepthCamera {
    /// Brennweite und Bildmitte in Bildpunkten des Tiefenbilds.
    var focal, center: SIMD2<Float>
    /// Von der Kamera in die Welt von ARKit, dort zeigt y nach oben.
    var transform: simd_float4x4

    /// Rechnet die Optik des Kamerabilds auf das kleinere Tiefenbild um.
    init(intrinsics k: simd_float3x3, imageSize: SIMD2<Float>, depthSize: SIMD2<Float>, transform: simd_float4x4) {
        let scale = depthSize / imageSize
        focal = SIMD2(k[0][0], k[1][1]) * scale
        center = (SIMD2(k[2][0], k[2][1]) + 0.5) * scale - 0.5
        self.transform = transform
    }

    /// Punkt im Raum zu einem Bildpunkt. depth ist der Abstand von der Kameraebene.
    func point(column: Int, row: Int, depth: Float) -> SIMD3<Float> {
        let p = (SIMD2(Float(column), Float(row)) - center) / focal * depth
        // Im Bild läuft y nach unten, die Kamera blickt entlang -z.
        let w = transform * SIMD4(p.x, -p.y, -depth, 1)
        return SIMD3(w.x, -w.z, w.y)
    }
}

// MARK: Datei

/// Fertige Datei einer Punktwolke.
struct CloudFile {
    let data: Data
    /// Herausgerechnete Verschiebung in Metern.
    var drift: Double?

    static func size(_ bytes: Int) -> String { bytes < 100_000 ? "unter 0,1 MB" : "\(decimal(Double(bytes) / 1_000_000, digits: 1)) MB" }
}

extension PointCloud {
    /// Binäres PLY, das auch Blender, MeshLab und CloudCompare öffnen. Einzelne Treffer sind meist Messfehler und bleiben weg.
    /// note: zusätzliche Bemerkung im Kopf der Datei, in einer Zeile.
    func ply(minHits: UInt16 = 2, note: String? = nil) -> Data {
        let kept = cells.values.filter { $0.hits >= minHits }
        var data = Data("""
        ply
        format binary_little_endian 1.0
        comment Raumscan, Meter, z nach oben, Raster \(spacing)\(note.map { "\ncomment " + $0 } ?? "")
        element vertex \(kept.count)
        property float x
        property float y
        property float z
        property ushort hits
        end_header

        """.utf8)
        data.reserveCapacity(data.count + kept.count * 14)
        for p in kept {
            for v in [p.position.x, p.position.y, p.position.z] { withUnsafeBytes(of: v.bitPattern.littleEndian) { data.append(contentsOf: $0) } }
            withUnsafeBytes(of: p.hits.littleEndian) { data.append(contentsOf: $0) }
        }
        return data
    }

    /// Aus Abschnitten zusammengesetzt, die Verschiebung unterwegs ist herausgerechnet.
    static func isAligned(ply data: Data) -> Bool { String(decoding: data.prefix(400), as: UTF8.self).contains("comment " + Alignment.mark) }

    /// Liest die Punkte einer Datei, die ply() geschrieben hat.
    static func read(ply data: Data) -> [Point]? {
        guard let end = data.range(of: Data("end_header\n".utf8)),
              let line = String(decoding: data[..<end.lowerBound], as: UTF8.self).split(separator: "\n").first(where: { $0.hasPrefix("element vertex ") }),
              let count = Int(line.dropFirst("element vertex ".count)), count >= 0, data.count - end.upperBound == count * 14 else { return nil }
        return data[end.upperBound...].withUnsafeBytes { b in
            (0..<count).map { i in
                func float(_ k: Int) -> Float { Float(bitPattern: UInt32(littleEndian: b.loadUnaligned(fromByteOffset: i * 14 + k * 4, as: UInt32.self))) }
                return Point(position: SIMD3(float(0), float(1), float(2)), hits: UInt16(littleEndian: b.loadUnaligned(fromByteOffset: i * 14 + 12, as: UInt16.self)))
            }
        }
    }

    /// Beispielraum mit einer Vorwand in der Ecke, zum Ausprobieren ohne LiDAR.
    static var example: PointCloud {
        let raw = RawScan.example, corners = (try? raw.corners) ?? [], floor = (try? raw.floor) ?? 0
        var cloud = PointCloud(spacing: 0.02)
        func fill(_ from: Vec, _ a: Vec, _ width: Double, bottom: Double, height: Double) {
            for s in stride(from: 0.005, to: width, by: 0.01) { for h in stride(from: 0.005, to: height, by: 0.01) {
                let p = from + a.unit * s
                cloud.insert(Point(position: SIMD3(Float(p.x), Float(p.y), Float(bottom + h)), hits: 2))
            } }
        }
        for s in raw.surfaces where s.kind == .wall { fill(s.center - s.direction.unit * (s.width / 2), s.direction, s.width, bottom: s.elevation - s.height / 2, height: s.height) }
        guard corners.count > 2 else { return cloud }
        let end = corners[2], u = (end - corners[1]).unit, inward = Vec(u.y, -u.x), left = end - u * 0.9
        fill(left + inward * 0.2, u, 0.9, bottom: floor, height: 1.2)
        fill(left, inward, 0.2, bottom: floor, height: 1.2)
        for n in stride(from: 0.005, to: 0.2, by: 0.01) { fill(left + inward * n, u, 0.9, bottom: floor + 1.195, height: 0.01) }
        return cloud
    }
}

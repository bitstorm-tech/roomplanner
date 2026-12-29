import Foundation

/// Ein gespeicherter Raum: Scan und Lasermaße. Der Grundriss wird daraus jedes Mal neu berechnet.
struct ScanRecord: Codable, Equatable, Identifiable {
    var id = UUID()
    var date = Date()
    var name: String
    var raw: RawScan
    var plan: ScannedPlan
    var measurements = Measurements()

    init(name: String, raw: RawScan) throws {
        self.name = name
        self.raw = raw
        plan = try ScannedPlan(raw)
    }

    var adjusted: AdjustedPlan { AdjustedPlan(plan, measurements) }
}

/// Dateiformat für den Befehl import_scan im Raumplaner.
struct ScanFile: Codable, Equatable {
    struct Wall: Codable, Equatable { var scanned: Double; var measured: Double? }
    struct Opening: Codable, Equatable { var type: String; var wall: Int; var offset, width, height, sill: Double }

    var format = "raumplaner-scan"
    var version = 1
    var name: String
    var height: Double
    var corners: [[Double]]
    var walls: [Wall]
    var openings: [Opening]

    init(_ record: ScanRecord) {
        let plan = record.adjusted, scanned = record.plan.corners.wallLengths
        let name = record.name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.name = name.isEmpty ? "Gescannter Raum" : String(name.prefix(80))
        height = rounded(plan.height)
        corners = plan.corners.map { [rounded($0.x), rounded($0.y)] }
        walls = scanned.indices.map { Wall(scanned: rounded(scanned[$0]), measured: record.measurements.walls[$0].map(rounded)) }
        openings = plan.openings.map { Opening(type: $0.kind.rawValue, wall: $0.wall + 1, offset: floored($0.offset), width: floored($0.width), height: floored($0.height), sill: floored($0.sill)) }
    }

    var data: Data {
        get throws {
            let e = JSONEncoder()
            e.outputFormatting = [.prettyPrinted, .sortedKeys]
            return try e.encode(self)
        }
    }

    /// Dateiname ohne Zeichen, die Dateisysteme nicht mögen.
    var fileName: String {
        name.components(separatedBy: CharacterSet(charactersIn: "/\\:?*\"<>|")).joined(separator: "-") + ".raumscan.json"
    }
}

/// Auf Zehntelmillimeter, wie der Raumplaner rechnet.
private func rounded(_ v: Double) -> Double { (v * 10_000).rounded() / 10_000 }
/// Abgerundet, damit eine Öffnung durch das Runden nie über das Wandende ragt.
private func floored(_ v: Double) -> Double { ((v * 10_000 + 1e-6).rounded(.down)) / 10_000 }

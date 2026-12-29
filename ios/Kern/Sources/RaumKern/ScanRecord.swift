import Foundation

/// Ein gespeicherter Raum: Scan und Lasermaße. Der Grundriss wird daraus jedes Mal neu berechnet.
struct ScanRecord: Codable, Equatable, Identifiable {
    var id = UUID()
    var date = Date()
    var name: String
    var raw: RawScan
    var plan: ScannedPlan
    var measurements = Measurements()
    /// nil, solange noch nicht gesucht wurde.
    var projections: [Projection]?
    /// Wände aus der Punktwolke, nil, solange noch nicht gerechnet wurde oder es keine Punktwolke gibt.
    var survey: Survey?

    init(name: String, raw: RawScan) throws {
        self.name = name
        self.raw = raw
        plan = try ScannedPlan(raw)
    }

    /// Vorsprünge, die in den Raumplaner gehen, mit den Lasermaßen.
    func chosenProjections(_ plan: AdjustedPlan) -> [(wall: Int, size: Projection.Size)] {
        let lengths = plan.corners.wallLengths
        return (projections ?? []).filter { !$0.ignored }.map { ($0.wall, $0.size(wallLength: lengths[$0.wall])) }
    }

    /// Der genaueste Grundriss ohne Lasermaße.
    var measured: ScannedPlan { survey?.plan ?? plan }
    var adjusted: AdjustedPlan { AdjustedPlan(measured, measurements) }
}

/// Dateiformat für die Befehle import_scan und replace_with_scan im Raumplaner.
struct ScanFile: Codable, Equatable {
    struct Wall: Codable, Equatable { var scanned: Double; var measured: Double? }
    struct Opening: Codable, Equatable { var type: String; var wall: Int; var offset, width, height, sill: Double }

    struct Projection: Codable, Equatable { var wall: Int; var offset, width, depth, height: Double }

    var format = "raumplaner-scan"
    var version = 1
    var name: String
    var height: Double
    var corners: [[Double]]
    var walls: [Wall]
    var openings: [Opening]
    /// Fehlt, wenn es keine gibt.
    var projections: [Projection]?

    init(_ record: ScanRecord) {
        let plan = record.adjusted, scanned = record.measured.corners.wallLengths
        let name = record.name.trimmingCharacters(in: .whitespacesAndNewlines)
        self.name = name.isEmpty ? "Gescannter Raum" : String(name.prefix(80))
        height = rounded(plan.height)
        corners = plan.corners.map { [rounded($0.x), rounded($0.y)] }
        walls = scanned.indices.map { Wall(scanned: rounded(scanned[$0]), measured: record.measurements.walls[$0].map(rounded)) }
        openings = plan.openings.map { Opening(type: $0.kind.rawValue, wall: $0.wall + 1, offset: floored($0.offset), width: floored($0.width), height: floored($0.height), sill: floored($0.sill)) }
        let boxes = record.chosenProjections(plan).map { Projection(wall: $0.wall + 1, offset: floored($0.size.offset), width: floored($0.size.width), depth: rounded($0.size.depth), height: rounded($0.size.height)) }
        projections = boxes.isEmpty ? nil : boxes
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

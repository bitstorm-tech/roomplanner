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
    /// Fotos der Oberflächen. nil bei Räumen aus Versionen der App ohne Fotos.
    var photos: [ScanPhoto]?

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

    /// Ecken in den Koordinaten des Scans, in denen auch Fotos und Punktwolke liegen, so genau wie bekannt.
    var scanCorners: [Vec] { get throws { try survey?.corners ?? raw.corners } }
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

    /// Name ohne Zeichen, die Dateisysteme nicht mögen, und ohne Endung.
    var fileName: String { Self.fileName(name) }

    static func fileName(_ name: String) -> String {
        name.components(separatedBy: CharacterSet(charactersIn: "/\\:?*\"<>|")).joined(separator: "-") 
    }
}

/// Datei für den Raumplaner: ein ZIP mit scan.json, fotos.json und den Bildern im Ordner fotos.
/// Eine Wohnung enthält statt scan.json alle Räume in wohnung.json, und fotos.json nennt die Fotos je Raum.
struct ScanPackage {
    static let fileExtension = "raumscan"

    private struct Photos: Codable { var photos: [Photo] }
    private struct HomePhotos: Codable { var rooms: [Photos] }
    private struct Photo: Codable {
        var file: String
        var surfaces: [PhotoSurface]
        /// Koordinaten wie die Ecken in scan.json, z ab dem Boden.
        var camera: PhotoCamera?
    }

    /// image liefert die JPEG-Datei zu einem Foto.
    static func write(_ record: ScanRecord, to url: URL, image: (ScanPhoto) throws -> Data) throws {
        var zip = try ZipFile(url)
        try zip.add("scan.json", try ScanFile(record).data)
        try zip.add("fotos.json", try encode(try add(record, prefix: "", to: &zip, image: image)))
        try zip.close()
    }

    /// records in der Reihenfolge von home.places.
    static func write(_ home: Home, _ records: [ScanRecord], to url: URL, image: (ScanPhoto, ScanRecord) throws -> Data) throws {
        var zip = try ZipFile(url), photos: [Photos] = []
        try zip.add("wohnung.json", try encode(try HomeFile(home, records)))
        for (i, record) in records.enumerated() { photos.append(try add(record, prefix: "\(i + 1)-", to: &zip) { try image($0, record) }) }
        try zip.add("fotos.json", try encode(HomePhotos(rooms: photos)))
        try zip.close()
    }

    private static func add(_ record: ScanRecord, prefix: String, to zip: inout ZipFile, image: (ScanPhoto) throws -> Data) throws -> Photos {
        let move = PlanMove(try record.scanCorners, onto: record.adjusted.corners), floor = try record.raw.floor
        var list: [Photo] = []
        for (i, photo) in (record.photos ?? []).enumerated() {
            let file = prefix + String(format: "%03d.jpg", i + 1)
            // Jedes Bild gleich wieder freigeben.
            try autoreleasepool { try zip.add("fotos/\(file)", try image(photo)) }
            list.append(Photo(file: file, surfaces: photo.surfaces, camera: photo.camera.map { move.apply($0, floor: floor).rounded }))
        }
        return Photos(photos: list)
    }

    private static func encode(_ value: some Encodable) throws -> Data {
        let e = JSONEncoder()
        e.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try e.encode(value)
    }
}

private extension PhotoCamera {
    var rounded: PhotoCamera {
        func round<V: SIMD>(_ v: V, _ k: Double) -> V where V.Scalar == Double { (v * k).rounded(.toNearestOrAwayFromZero) / k }
        return PhotoCamera(position: round(position, 1e4), right: round(right, 1e5), down: round(down, 1e5), focal: round(focal, 10), center: round(center, 10), size: size)
    }
}

/// Auf Zehntelmillimeter, wie der Raumplaner rechnet.
private func rounded(_ v: Double) -> Double { (v * 10_000).rounded() / 10_000 }
/// Abgerundet, damit eine Öffnung durch das Runden nie über das Wandende ragt.
private func floored(_ v: Double) -> Double { ((v * 10_000 + 1e-6).rounded(.down)) / 10_000 }

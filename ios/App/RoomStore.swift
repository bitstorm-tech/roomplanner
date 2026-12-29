import Foundation
import Observation

/// Gespeicherte Räume, je Raum eine Datei im Dokumentenordner der App.
@Observable
final class RoomStore {
    private(set) var records: [ScanRecord] = []
    var error: String?

    private let folder = URL.documentsDirectory.appending(path: "raeume")

    init() {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        records = files.compactMap { try? JSONDecoder().decode(ScanRecord.self, from: Data(contentsOf: $0)) }.sorted { $0.date > $1.date }
    }

    func add(_ raw: RawScan, name: String? = nil) throws -> ScanRecord {
        let record = try ScanRecord(name: name ?? "Raum \(records.count + 1)", raw: raw)
        records.insert(record, at: 0)
        save(record)
        return record
    }

    func update(_ record: ScanRecord) {
        guard let i = records.firstIndex(where: { $0.id == record.id }), records[i] != record else { return }
        records[i] = record
        save(record)
    }

    func delete(_ record: ScanRecord) {
        do {
            try FileManager.default.removeItem(at: file(record))
            records.removeAll { $0.id == record.id }
        } catch { self.error = "„\(record.name)“ ließ sich nicht löschen: \(error.localizedDescription)" }
    }

    private func file(_ record: ScanRecord) -> URL { folder.appending(path: "\(record.id.uuidString).json") }

    private func save(_ record: ScanRecord) {
        do { try JSONEncoder().encode(record).write(to: file(record), options: .atomic) }
        catch { self.error = "„\(record.name)“ ließ sich nicht speichern: \(error.localizedDescription)" }
    }
}

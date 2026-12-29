import Foundation
import Observation

/// Gespeicherte Räume, je Raum eine Datei im Dokumentenordner der App.
@Observable
final class RoomStore {
    private(set) var records: [ScanRecord] = []
    var error: String?

    private let folder = URL.documentsDirectory.appending(path: "raeume")

    init() {
        SharedFile.clear()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        records = files.filter { $0.pathExtension == "json" }.compactMap { try? JSONDecoder().decode(ScanRecord.self, from: Data(contentsOf: $0)) }.sorted { $0.date > $1.date }
    }

    func add(_ raw: RawScan, cloud: CloudFile?, name: String? = nil) throws -> ScanRecord {
        let record = try ScanRecord(name: name ?? "Raum \(records.count + 1)", raw: raw)
        records.insert(record, at: 0)
        save(record)
        if let cloud { save(cloud, of: record) }
        return record
    }

    func update(_ record: ScanRecord) {
        guard let i = records.firstIndex(where: { $0.id == record.id }), records[i] != record else { return }
        records[i] = record
        save(record)
    }

    func delete(_ record: ScanRecord) -> Bool {
        do {
            guard deleteCloud(of: record) else { return false }
            try FileManager.default.removeItem(at: file(record))
            records.removeAll { $0.id == record.id }
            return true
        } catch {
            self.error = "„\(record.name)“ ließ sich nicht löschen: \(error.localizedDescription)"
            return false
        }
    }

    // MARK: Punktwolke

    /// Ort und Größe der Punktwolke, nil, wenn es keine gibt.
    func cloud(of record: ScanRecord) -> (url: URL, bytes: Int)? {
        let url = cloudFile(record)
        guard let bytes = try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int else { return nil }
        return (url, bytes)
    }

    @discardableResult
    func deleteCloud(of record: ScanRecord) -> Bool {
        // Auch Kopien vom Teilen geben sonst keinen Speicher frei.
        SharedFile.clear()
        guard cloud(of: record) != nil else { return true }
        do { try FileManager.default.removeItem(at: cloudFile(record)); return true } catch {
            self.error = "Die Punktwolke von „\(record.name)“ ließ sich nicht löschen: \(error.localizedDescription)"
            return false
        }
    }

    private func save(_ cloud: CloudFile, of record: ScanRecord) {
        var url = cloudFile(record)
        do {
            try cloud.data.write(to: url, options: .atomic)
            // Die großen Dateien sollen nicht auch noch das iCloud-Backup füllen.
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch { self.error = "Der Raum ist gespeichert, seine Punktwolke nicht: \(error.localizedDescription)" }
    }

    private func cloudFile(_ record: ScanRecord) -> URL { folder.appending(path: "\(record.id.uuidString).ply") }
    private func file(_ record: ScanRecord) -> URL { folder.appending(path: "\(record.id.uuidString).json") }

    private func save(_ record: ScanRecord) {
        do { try JSONEncoder().encode(record).write(to: file(record), options: .atomic) }
        catch { self.error = "„\(record.name)“ ließ sich nicht speichern: \(error.localizedDescription)" }
    }
}

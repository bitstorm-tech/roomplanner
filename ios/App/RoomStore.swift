import Foundation
import Observation
import UIKit

/// Gespeicherte Räume, je Raum eine Datei im Dokumentenordner der App.
@Observable
final class RoomStore {
    private(set) var records: [ScanRecord] = []
    private(set) var homes: [Home] = []
    var error: String?

    private let folder = URL.documentsDirectory.appending(path: "raeume"), homeFolder = URL.documentsDirectory.appending(path: "wohnungen")

    init() {
        SharedFile.clear()
        PhotoRecorder.clear()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: homeFolder, withIntermediateDirectories: true)
        func read<T: Decodable>(_ type: T.Type, _ folder: URL) -> [T] {
            ((try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []).filter { $0.pathExtension == "json" }.compactMap { try? JSONDecoder().decode(type, from: Data(contentsOf: $0)) }
        }
        records = read(ScanRecord.self, folder).sorted { $0.date > $1.date }
        homes = read(Home.self, homeFolder).sorted { $0.date > $1.date }
    }

    func add(_ raw: RawScan, cloud: CloudFile?, photos: [PhotoRecorder.Taken] = [], name: String? = nil) throws -> ScanRecord {
        var record = try ScanRecord(name: name ?? nextName, raw: raw)
        record.photos = move(photos, to: record)
        records.insert(record, at: 0)
        save(record)
        if let cloud { save(cloud, of: record) }
        return record
    }

    var nextName: String { "Raum \(records.count + 1)" }

    func update(_ record: ScanRecord) {
        guard let i = records.firstIndex(where: { $0.id == record.id }), records[i] != record else { return }
        records[i] = record
        save(record)
    }

    func delete(_ record: ScanRecord) -> Bool {
        do {
            guard deleteCloud(of: record) else { return false }
            if FileManager.default.fileExists(atPath: photoFolder(record).path) { try FileManager.default.removeItem(at: photoFolder(record)) }
            try FileManager.default.removeItem(at: file(record))
            records.removeAll { $0.id == record.id }
            leaveHome(record)
            return true
        } catch {
            self.error = "„\(record.name)“ ließ sich nicht löschen: \(error.localizedDescription)"
            return false
        }
    }

    // MARK: Wohnungen

    /// Räume ohne Wohnung.
    var singles: [ScanRecord] { let taken = Set(homes.flatMap(\.places).map(\.room)); return records.filter { !taken.contains($0.id) } }

    /// Räume einer Wohnung in der Reihenfolge der Aufnahme.
    func rooms(of home: Home) -> [ScanRecord] { home.places.compactMap { p in records.first { $0.id == p.room } } }

    var nextHomeName: String { homes.isEmpty ? "Wohnung" : "Wohnung \(homes.count + 1)" }

    /// Legt die Wohnung an oder speichert ihren neuen Stand.
    func save(_ home: Home) {
        if let i = homes.firstIndex(where: { $0.id == home.id }) {
            guard homes[i] != home else { return }
            homes[i] = home
        } else { homes.insert(home, at: 0) }
        do { try JSONEncoder().encode(home).write(to: file(home), options: .atomic) }
        catch { self.error = "„\(home.name)“ ließ sich nicht speichern: \(error.localizedDescription)" }
    }

    /// Löscht eine Wohnung mit allen Räumen.
    func delete(_ home: Home) -> Bool {
        // Beim vorletzten Raum löst sich die Wohnung von selbst auf.
        for record in rooms(of: home) { guard delete(record) else { return false } }
        remove(home)
        return true
    }

    private func leaveHome(_ record: ScanRecord) {
        guard var home = homes.first(where: { $0.places.contains { $0.room == record.id } }) else { return }
        home.places.removeAll { $0.room == record.id }
        // Ein einzelner Raum ist keine Wohnung.
        if home.places.count < 2 { remove(home) } else { save(home) }
    }

    private func remove(_ home: Home) {
        try? FileManager.default.removeItem(at: file(home))
        homes.removeAll { $0.id == home.id }
    }

    private func file(_ home: Home) -> URL { homeFolder.appending(path: "\(home.id.uuidString).json") }

    // MARK: Auswertung

    /// Wertet die Punktwolke einmal je Raum aus, auch bei Räumen aus früheren Versionen der App. nil, wenn nichts zu tun ist.
    func evaluation(of record: ScanRecord) -> (() async -> (projections: [Projection]?, survey: Survey?))? {
        let raw = record.raw, needsProjections = record.projections == nil, needsSurvey = record.survey == nil
        guard needsProjections || needsSurvey, let url = cloud(of: record)?.url else { return nil }
        return {
            await Task.detached(priority: .userInitiated) {
                guard let data = try? Data(contentsOf: url), let points = PointCloud.read(ply: data) else { return (needsProjections ? [] : nil, nil) }
                return (needsProjections ? (try? Projection.find(in: points, scan: raw)) ?? [] : nil,
                        needsSurvey ? try? Survey(points: points, raw: raw, aligned: PointCloud.isAligned(ply: data)) : nil)
            }.value
        }
    }

    // MARK: Fotos

    func file(of photo: ScanPhoto, in record: ScanRecord) -> URL { photoFolder(record).appending(path: "\(photo.id.uuidString).jpg") }

    /// Speichert ein von Hand aufgenommenes Foto. Angaben wie Ort und Zeit gehen dabei nicht mit.
    func add(_ image: UIImage, of surface: PhotoSurface, to record: inout ScanRecord) {
        let scale = min(1, 2048 / max(image.size.width * image.scale, image.size.height * image.scale)) * image.scale
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded()), format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let data = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.85) { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        let photo = ScanPhoto(surfaces: [surface])
        do {
            try FileManager.default.createDirectory(at: photoFolder(record), withIntermediateDirectories: true)
            try data.write(to: file(of: photo, in: record), options: .atomic)
            record.photos = (record.photos ?? []) + [photo]
            // Die Seite des Raums ist gerade verdeckt und speichert deshalb nicht selbst.
            update(record)
        } catch { self.error = "Das Foto ließ sich nicht speichern: \(error.localizedDescription)" }
    }

    func delete(_ photos: [ScanPhoto], from record: inout ScanRecord) {
        // Auch Kopien vom Teilen enthalten die Fotos.
        SharedFile.clear()
        for photo in photos {
            let url = file(of: photo, in: record)
            do {
                if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
                record.photos?.removeAll { $0.id == photo.id }
            } catch { self.error = "Ein Foto ließ sich nicht löschen: \(error.localizedDescription)" }
        }
        update(record)
    }

    /// Holt die Fotos eines Scans aus dem Zwischenordner.
    private func move(_ taken: [PhotoRecorder.Taken], to record: ScanRecord) -> [ScanPhoto] {
        var failed: Error?
        try? FileManager.default.createDirectory(at: photoFolder(record), withIntermediateDirectories: true)
        let kept = taken.filter { t in
            do { try FileManager.default.moveItem(at: t.file, to: file(of: t.photo, in: record)); return true } catch { failed = error; return false }
        }
        if let failed { self.error = "Der Raum ist gespeichert, aber nicht alle Fotos: \(failed.localizedDescription)" }
        return kept.map(\.photo)
    }

    private func photoFolder(_ record: ScanRecord) -> URL { folder.appending(path: record.id.uuidString) }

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

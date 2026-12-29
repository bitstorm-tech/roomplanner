import Foundation

/// Schreibt ein ZIP ohne Kompression, JPEGs würden dadurch ohnehin nicht kleiner.
/// Es entsteht direkt auf der Platte, denn die Fotos einer Wohnung sind zusammen über 100 MB groß.
struct ZipFile {
    private let file: FileHandle
    private var position = 0, directory = Data(), count: UInt16 = 0

    init(_ url: URL) throws {
        try Data().write(to: url)
        file = try FileHandle(forWritingTo: url)
    }

    mutating func add(_ name: String, _ data: Data) throws {
        let name = Data(name.utf8), crc = Self.crc(data), size = UInt32(data.count), start = UInt32(position)
        // Version, Kennzeichen für UTF-8, keine Kompression, 1.1.1980, Prüfsumme, zweimal die Größe, Länge des Namens, keine Zusätze.
        let common = Self.bytes(UInt16(20), UInt16(0x0800), UInt16(0), UInt16(0), UInt16(0x21)) + Self.bytes(crc, size, size) + Self.bytes(UInt16(name.count), UInt16(0))
        let head = Self.bytes(UInt32(0x0403_4b50)) + common + name
        try file.write(contentsOf: head)
        try file.write(contentsOf: data)
        position += head.count + data.count
        directory += Self.bytes(UInt32(0x0201_4b50)) + Self.bytes(UInt16(20)) + common + Self.bytes(UInt16(0), UInt16(0), UInt16(0)) + Self.bytes(UInt32(0), start) + name
        count += 1
    }

    func close() throws {
        try file.write(contentsOf: directory + Self.bytes(UInt32(0x0605_4b50)) + Self.bytes(UInt16(0), UInt16(0), count, count) + Self.bytes(UInt32(directory.count), UInt32(position)) + Self.bytes(UInt16(0)))
        try file.close()
    }

    private static func bytes<T: FixedWidthInteger>(_ values: T...) -> Data {
        values.reduce(into: Data()) { d, v in withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
    }

    private static let table: [UInt32] = (0..<256).map { i in (0..<8).reduce(UInt32(i)) { c, _ in c & 1 == 1 ? 0xEDB8_8320 ^ (c >> 1) : c >> 1 } }

    static func crc(_ data: Data) -> UInt32 {
        ~data.withUnsafeBytes { raw in table.withUnsafeBufferPointer { t in raw.reduce(~UInt32(0)) { t[Int(($0 ^ UInt32($1)) & 0xFF)] ^ ($0 >> 8) } } }
    }
}

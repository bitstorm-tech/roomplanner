import Foundation

/// Erkannte Flächen, wie RoomPlan sie liefert, unabhängig von dessen Typen. So lässt sich alles Weitere ohne iPhone testen.
struct RawScan: Codable, Equatable {
    enum Kind: String, Codable { case wall, door, window, passage }

    struct Surface: Codable, Equatable {
        var kind: Kind
        /// Mitte der Fläche im Grundriss.
        var center: Vec
        /// Höhe der Mitte. Der Nullpunkt ist beliebig.
        var elevation: Double
        /// Richtung der Breite im Grundriss.
        var direction: Vec
        var width, height: Double
        var curved = false
    }

    var surfaces: [Surface]
}

// swift-tools-version: 5.10
import PackageDescription

// Nur zum Testen auf dem Mac. Die App übersetzt dieselben Dateien direkt mit.
let package = Package(
    name: "RaumKern",
    platforms: [.macOS(.v14), .iOS(.v17)],
    targets: [
        .target(name: "RaumKern"),
        .testTarget(name: "RaumKernTests", dependencies: ["RaumKern"]),
    ]
)

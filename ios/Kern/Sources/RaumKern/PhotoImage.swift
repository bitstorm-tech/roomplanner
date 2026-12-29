import CoreImage
import CoreVideo
import Foundation

/// Macht aus einem Kamerabild ein aufrechtes JPEG.
struct PhotoImage {
    static let longSide = 1920.0
    private let context = CIContext(options: [.cacheIntermediates: false])

    /// Liefert das Bild und die dazu passende Kamera. camera gehört zum ungedrehten Bild.
    func jpeg(_ buffer: CVPixelBuffer, camera: PhotoCamera) -> (data: Data, camera: PhotoCamera)? {
        let turns = camera.turnsToUpright, scale = min(1, Self.longSide / max(camera.size.x, camera.size.y))
        let orientation: CGImagePropertyOrientation = [.up, .right, .down, .left][turns]
        var image = CIImage(cvPixelBuffer: buffer).oriented(orientation)
        if scale < 1 { image = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale), highQualityDownsample: true) }
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let data = context.jpegRepresentation(of: image, colorSpace: space, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.8]) else { return nil }
        return (data, camera.turned(turns).scaled(scale))
    }
}

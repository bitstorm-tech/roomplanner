import SwiftUI

@main
struct RaumscanApp: App {
    @State private var store = RoomStore()

    var body: some Scene {
        WindowGroup { RoomList().environment(store) }
    }
}

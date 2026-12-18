import SwiftUI

@main
struct WebDepApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .onChange(of: scenePhase) { _, phase in
                    // Lock when the app leaves the foreground so a borrowed phone shows nothing.
                    if phase == .background { model.lock() }
                }
        }
    }
}

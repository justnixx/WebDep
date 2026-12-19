import SwiftUI

@main
struct WebDepApp: App {
    @State private var model = AppModel()
    @State private var store = LiveStore()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(store)
                .onChange(of: scenePhase) { _, phase in
                    // Lock only after ten minutes away, so a quick app switch keeps your place.
                    switch phase {
                    case .background: model.didEnterBackground()
                    case .active: model.didBecomeActive()
                    default: break
                    }
                }
        }
    }
}

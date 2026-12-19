import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(LiveStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    private var shouldPoll: Bool { scenePhase == .active && model.isSignedIn && !model.isLocked }

    var body: some View {
        ZStack {
            if !model.isSignedIn {
                ConnectView()
            } else {
                // Kept alive underneath the lock, so unlocking returns to the same screen.
                MainTabs()
                if model.isLocked { LockView().transition(.opacity) }
                // Hides the screen in the app switcher.
                if scenePhase != .active && !model.isLocked { PrivacyCover() }
            }
        }
        // No scroll bars anywhere: the app stays visually quiet.
        .scrollIndicators(.hidden)
        .onAppear { store.bind(model) }
        // One refresh loop, and only while the app is in front.
        .onChange(of: shouldPoll, initial: true) { _, on in
            store.bind(model)
            if on { store.setActive(true) } else { store.setActive(false) }
        }
        .onChange(of: model.isSignedIn) { _, signedIn in if !signedIn { store.reset() } }
        // Another panel was opened: drop the old panel's lists and graphs, then start fresh.
        .onChange(of: model.panelEpoch) { _, _ in
            store.reset()
            MetricHistory.shared.clear()
            if shouldPoll { store.setActive(true) }
        }
        .sheet(isPresented: Binding(get: { model.addingPanel }, set: { model.addingPanel = $0 })) {
            NavigationStack { ConnectView(embedded: true) }
        }
    }
}

struct PrivacyCover: View {
    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
            Image("Logo").resizable().scaledToFit().frame(width: 84, height: 84)
        }
    }
}

struct LockView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 16) {
            Image("Logo").resizable().scaledToFit().frame(width: 84, height: 84)
                .shadow(color: Brand.blue.opacity(0.35), radius: 16, y: 6)
            Text("WebDep is locked").appText(.title)
            Button { Task { await model.unlock() } } label: {
                Label("Unlock", systemImage: "faceid")
            }
            .buttonStyle(BrandButtonStyle())
            .frame(maxWidth: 220)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(.systemBackground).ignoresSafeArea())
        .task { await model.unlock() }
    }
}

struct MainTabs: View {
    @SceneStorage("mainTab") private var tab = 0

    var body: some View {
        TabView(selection: $tab) {
            NavigationStack { HomeView() }
                .tabItem { Label("Overview", systemImage: "square.grid.2x2") }
                .tag(0)
            NavigationStack { UptimeView() }
                .tabItem { Label("Uptime", systemImage: "waveform.path.ecg") }
                .tag(1)
            NavigationStack { NodesView() }
                .tabItem { Label("Nodes", systemImage: "server.rack") }
                .tag(2)
            NavigationStack { AdminView() }
                .tabItem { Label("Admin", systemImage: "gearshape") }
                .tag(3)
        }
        .tint(Brand.blue)
    }
}

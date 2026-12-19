import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if !model.isSignedIn {
                ConnectView()
            } else if model.isLocked {
                LockView()
            } else {
                MainTabs()
            }
        }
        // No scroll bars anywhere: the app stays visually quiet.
        .scrollIndicators(.hidden)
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
        .task { await model.unlock() }
    }
}

struct MainTabs: View {
    var body: some View {
        TabView {
            NavigationStack { HomeView() }
                .tabItem { Label("Overview", systemImage: "square.grid.2x2") }
            NavigationStack { UptimeView() }
                .tabItem { Label("Uptime", systemImage: "waveform.path.ecg") }
            NavigationStack { NodesView() }
                .tabItem { Label("Nodes", systemImage: "server.rack") }
            NavigationStack { AdminView() }
                .tabItem { Label("Admin", systemImage: "gearshape") }
        }
        .tint(Brand.blue)
    }
}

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
            Text("WebDep is locked").font(.title3.bold())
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
            NavigationStack { OverviewView() }
                .tabItem { Label("Apps", systemImage: "square.stack.3d.up") }
            NavigationStack { DatabasesView() }
                .tabItem { Label("Databases", systemImage: "cylinder.split.1x2") }
            NavigationStack { UptimeView() }
                .tabItem { Label("Uptime", systemImage: "waveform.path.ecg") }
            NavigationStack { AdminView() }
                .tabItem { Label("Admin", systemImage: "gearshape.2") }
        }
        .tint(Brand.blue)
    }
}

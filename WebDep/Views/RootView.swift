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
    }
}

struct LockView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: "lock.fill").font(.system(size: 44)).foregroundStyle(.secondary)
            Text("WebDep is locked").font(.title3.bold())
            Button("Unlock") { Task { await model.unlock() } }
                .buttonStyle(.borderedProminent)
        }
        .task { await model.unlock() }
    }
}

struct MainTabs: View {
    var body: some View {
        TabView {
            NavigationStack { OverviewView() }
                .tabItem { Label("Apps", systemImage: "square.stack.3d.up") }
            NavigationStack { UptimeView() }
                .tabItem { Label("Uptime", systemImage: "waveform.path.ecg") }
        }
    }
}

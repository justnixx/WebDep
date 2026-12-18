import SwiftUI

/// Panel version, release channel, update, restart and the other panel-wide tools.
struct PanelStatusView: View {
    @Environment(AppModel.self) private var model
    @State private var version: PanelVersion?
    @State private var error: String?
    @State private var notice: String?
    @State private var confirmRestart = false
    @State private var confirmUpdate = false
    @State private var pendingChannel: String?
    @State private var repo = ""
    @State private var confirmFleet = false
    @State private var busy = false

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            AsyncContent(value: version, error: error, retry: { await load(refresh: false) }) { v in
                VStack(spacing: Spacing.l) {
                    Card {
                        VStack(spacing: Spacing.s + 2) {
                            InfoRow(label: "Version", value: v.currentVersion ?? "–")
                            InfoRow(label: "Latest in channel", value: v.remoteVersion ?? "–")
                            InfoRow(label: "Update", value: updateText(v))
                            HStack {
                                Text("Channel").appText(.subhead).foregroundStyle(.secondary)
                                Spacer()
                                Picker("Channel", selection: Binding(get: { v.channel ?? "stable" }, set: { pendingChannel = $0 })) {
                                    Text("Stable").tag("stable")
                                    Text("Beta").tag("beta")
                                }
                                .pickerStyle(.segmented).frame(maxWidth: 180)
                            }
                        }
                    }
                    if let check = v.checkError, !check.isEmpty {
                        Text(check).appText(.footnote).foregroundStyle(Color.statusWarning).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    HStack(spacing: Spacing.s + 2) {
                        Button { Task { await load(refresh: true) } } label: { Label("Check", systemImage: "arrow.triangle.2.circlepath") }
                            .buttonStyle(ActionButtonStyle())
                        Button { confirmUpdate = true } label: { Label("Install", systemImage: "arrow.down.circle") }
                            .buttonStyle(ActionButtonStyle(tint: .green))
                            .disabled(v.hasUpdate != true || v.updateInProgress == true)
                    }
                    .disabled(busy)
                    FieldBox(icon: "link") {
                        TextField("Update source, for example owner/repo", text: $repo).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                    Button { guarded("Change the update source", { let r = repo; try await model.call { try await $0.send("POST", "/api/system/update/repo", body: ["repo": r]) } }, done: "Update source saved.") } label: { Text("Save update source") }
                        .buttonStyle(ActionButtonStyle()).disabled(busy || repo.trimmingCharacters(in: .whitespaces).isEmpty)
                    Button { confirmFleet = true } label: { Label("Update every node", systemImage: "server.rack") }
                        .buttonStyle(ActionButtonStyle(tint: .orange)).disabled(busy)
                    VStack(spacing: Spacing.s + 2) {
                        NavigationLink { PanelSettingsView() } label: { LinkRow(icon: "gearshape", title: "Panel settings") }
                        NavigationLink { PanelBackupsView() } label: { LinkRow(icon: "externaldrive.badge.timemachine", title: "Panel backups") }
                        NavigationLink { JSONScreen(title: "Monitor", path: "/api/monitor", refreshSeconds: 5) } label: { LinkRow(icon: "gauge.with.dots.needle.67percent", title: "Resource monitor") }
                        NavigationLink { JSONScreen(title: "Network", path: "/api/overview/network", refreshSeconds: 5) } label: { LinkRow(icon: "arrow.up.arrow.down", title: "Network overview") }
                        NavigationLink { JSONScreen(title: "Limits", path: "/api/limits") } label: { LinkRow(icon: "gauge.with.needle", title: "Limits of every app") }
                        NavigationLink { JSONScreen(title: "Limit alerts", path: "/api/limit-events") } label: { LinkRow(icon: "bell.badge", title: "Limit alerts") }
                        NavigationLink { JSONScreen(title: "Update status", path: "/api/system/update/status", refreshSeconds: 3) } label: { LinkRow(icon: "square.and.arrow.down", title: "Update progress") }
                        NavigationLink { JSONScreen(title: "Web server", path: "/api/caddy/status") } label: { LinkRow(icon: "network", title: "Web server status") }
                        Button { runPlain("POST", "/api/system/notify-test", "Test notification sent.") } label: { LinkRow(icon: "paperplane", title: "Send a test notification") }
                        Button { runPlain("POST", "/api/cache/clear", "Cache cleared.") } label: { LinkRow(icon: "trash.slash", title: "Clear the cache") }
                    }
                    .buttonStyle(.plain)
                    Button(role: .destructive) { confirmRestart = true } label: { Label("Restart panel", systemImage: "arrow.clockwise") }
                        .buttonStyle(ActionButtonStyle(tint: .red)).disabled(busy)
                }
            }
            if let error, version != nil { ErrorBanner(text: error) }
        }
        .navigationTitle("Panel")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Switch to the \(pendingChannel ?? "") channel?", isPresented: Binding(get: { pendingChannel != nil }, set: { if !$0 { pendingChannel = nil } }), titleVisibility: .visible) {
            if let c = pendingChannel { Button("Switch to \(c)") { setChannel(c) } }
        } message: {
            Text(pendingChannel == "beta" ? "Beta builds come from the develop branch and may be unstable." : "Stable releases come from the main branch. Nothing is downgraded automatically.")
        }
        .confirmationDialog("Install the update?", isPresented: $confirmUpdate, titleVisibility: .visible) {
            Button("Install and restart") { install() }
        } message: {
            Text("The panel restarts when the update finishes.")
        }
        .confirmationDialog("Update the panel and every connected node?", isPresented: $confirmFleet, titleVisibility: .visible) {
            Button("Update everything", role: .destructive) {
                guarded("Update every node", { try await model.call { try await $0.send("POST", "/api/cluster/fleet-update") } }, done: "Fleet update started.")
            }
        } message: {
            Text("Nodes restart as they update.")
        }
        .confirmationDialog("Restart the panel?", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("Restart", role: .destructive) { restart() }
        } message: {
            Text("The panel is unreachable for a few seconds. Running apps keep running.")
        }
        .refreshable { await load(refresh: false) }
        .task { await load(refresh: false) }
    }

    private func updateText(_ v: PanelVersion) -> String {
        if v.updateInProgress == true { return "Installing…" }
        if v.readyToRestart == true { return "Ready to restart" }
        return v.hasUpdate == true ? "Available" : "Up to date"
    }

    private func load(refresh: Bool) async {
        do {
            let q = refresh ? [URLQueryItem(name: "refresh", value: "1")] : []
            version = try await model.call { try await $0.get(PanelVersion.self, "/api/system/version", query: q) }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func guarded(_ reason: String, _ work: @escaping () async throws -> Void, done: String) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: reason) else { return }
            do {
                try await work()
                notice = done
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func runPlain(_ method: String, _ path: String, _ done: String) {
        guarded("Panel action", { try await model.call { try await $0.send(method, path) } }, done: done)
    }

    private func setChannel(_ c: String) {
        guarded("Change the release channel", {
            try await model.call { try await $0.send("PUT", "/api/system/update/channel", body: ["channel": c]) }
            await load(refresh: true)
        }, done: "Channel set to \(c).")
    }

    private func install() {
        guarded("Install the panel update", { try await model.call { try await $0.send("POST", "/api/system/update") } }, done: "Update started. The panel restarts when it is done.")
    }

    private func restart() {
        guarded("Restart the panel", { try await model.call { try await $0.send("POST", "/api/system/restart") } }, done: "Restart requested.")
    }
}

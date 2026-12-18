import SwiftUI

struct PanelStatusView: View {
    @Environment(AppModel.self) private var model
    @State private var version: PanelVersion?
    @State private var error: String?
    @State private var notice: String?
    @State private var confirmRestart = false
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if let v = version {
                Card {
                    VStack(spacing: 10) {
                        InfoRow(label: "Version", value: v.currentVersion ?? "–")
                        InfoRow(label: "Channel", value: (v.channel ?? "stable").capitalized)
                        InfoRow(label: "Latest in channel", value: v.remoteVersion ?? "–")
                        InfoRow(label: "Update", value: updateText(v))
                    }
                }
                if let check = v.checkError, !check.isEmpty {
                    Text(check).appText(.footnote).foregroundStyle(.orange)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Text("Updates and the release channel are changed from the panel in a browser.")
                .appText(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(role: .destructive) { confirmRestart = true } label: {
                Label("Restart panel", systemImage: "arrow.clockwise")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
            .disabled(busy)
        }
        .navigationTitle("Panel")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Restart the panel?", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("Restart", role: .destructive) { restart() }
        } message: {
            Text("The panel is unreachable for a few seconds. Running apps keep running.")
        }
        .refreshable { await load() }
        .overlay { if version == nil && error == nil { ProgressView() } }
        .task { await load() }
    }

    private func updateText(_ v: PanelVersion) -> String {
        if v.updateInProgress == true { return "Installing…" }
        if v.readyToRestart == true { return "Ready to restart" }
        return v.hasUpdate == true ? "Available" : "Up to date"
    }

    private func load() async {
        do {
            version = try await model.call { try await $0.get(PanelVersion.self, "/api/system/version") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func restart() {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Restart the panel") else {
                error = "Not confirmed."
                return
            }
            do {
                try await model.call { try await $0.send("POST", "/api/system/restart") }
                error = nil
                notice = "Restart requested."
            } catch {
                self.error = describe(error)
            }
        }
    }
}

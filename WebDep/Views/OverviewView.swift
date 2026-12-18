import SwiftUI

struct OverviewView: View {
    @Environment(AppModel.self) private var model
    @State private var overview: Overview?
    @State private var error: String?
    @State private var showSettings = false

    var body: some View {
        List {
            if let error {
                Section { Text(error).foregroundStyle(.red) }
            }
            if let summary = overview?.summary {
                Section("Server") {
                    LabeledContent("Running", value: "\(summary.runningWorkloadsCount ?? 0) of \(summary.totalWorkloadsCount ?? 0)")
                    if let mem = summary.totalManagedMemoryFormatted { LabeledContent("Apps memory", value: mem) }
                    if let cpu = summary.totalManagedCpu { LabeledContent("Apps CPU", value: String(format: "%.1f%%", cpu)) }
                    if let nodes = overview?.nodeCount, nodes > 1 { LabeledContent("Nodes", value: "\(nodes)") }
                }
            }
            Section("Apps") {
                if let projects = overview?.projects, !projects.isEmpty {
                    ForEach(projects) { item in
                        NavigationLink(value: item.project.id) { AppRow(item: item) }
                    }
                } else if overview != nil {
                    Text("No apps yet.").foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("WebDep")
        .navigationDestination(for: Int.self) { id in
            if let item = overview?.projects.first(where: { $0.id == id }) {
                AppDetailView(item: item)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showSettings = true } label: { Image(systemName: "gearshape") }
            }
        }
        .sheet(isPresented: $showSettings) { SettingsView() }
        .refreshable { await load() }
        .overlay { if overview == nil && error == nil { ProgressView() } }
        .task {
            // Refresh while the screen is visible; SwiftUI cancels this when it goes away.
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    private func load() async {
        do {
            overview = try await model.call { try await $0.get(Overview.self, "/api/overview") }
            error = nil
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
        }
    }
}

struct AppRow: View {
    let item: OverviewProject

    var body: some View {
        HStack(spacing: 12) {
            Circle().fill(item.app.running ? Color.green : Color.gray).frame(width: 10, height: 10)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.project.name).font(.body)
                Text(subtitle).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private var subtitle: String {
        var parts = [item.app.running ? "Running" : (item.project.appStatus ?? "Stopped").capitalized]
        if let domain = item.project.domains?.first { parts.append(domain) }
        return parts.joined(separator: " · ")
    }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section("Panel") {
                    LabeledContent("Address", value: model.serverURL?.absoluteString ?? "")
                    LabeledContent("This device", value: model.deviceName)
                }
                Section {
                    Button("Sign out and forget this device", role: .destructive) {
                        Task { await model.signOut(); dismiss() }
                    }
                } footer: {
                    Text("Signing out ends this device's session on the panel.")
                }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

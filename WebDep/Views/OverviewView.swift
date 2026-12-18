import SwiftUI

struct OverviewView: View {
    @Environment(AppModel.self) private var model
    @State private var overview: Overview?
    @State private var error: String?
    @State private var showSettings = false

    var body: some View {
        ScrollView {
            VStack(spacing: 18) {
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote).foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let summary = overview?.summary {
                    HStack(spacing: 12) {
                        StatTile(title: "Running", value: "\(summary.runningWorkloadsCount ?? 0)/\(summary.totalWorkloadsCount ?? 0)", icon: "play.circle.fill", tint: .green)
                        if let mem = summary.totalManagedMemoryFormatted {
                            StatTile(title: "Memory", value: mem, icon: "memorychip", tint: Brand.blue)
                        }
                        if let cpu = summary.totalManagedCpu {
                            StatTile(title: "CPU", value: String(format: "%.1f%%", cpu), icon: "cpu", tint: Brand.cyan)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: 10) {
                    Text("Apps").font(.title3.bold())
                    if let projects = overview?.projects, !projects.isEmpty {
                        ForEach(projects) { item in
                            NavigationLink(value: item.project.id) {
                                Card {
                                    HStack {
                                        AppRow(item: item)
                                        Spacer()
                                        Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.tertiary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    } else if overview != nil {
                        Card { Text("No apps yet.").foregroundStyle(.secondary) }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
        }
        .background(Color(.systemGroupedBackground))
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

struct StatTile: View {
    let title: String
    let value: String
    let icon: String
    let tint: Color

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: icon).foregroundStyle(tint)
                Text(value).font(.headline).lineLimit(1).minimumScaleFactor(0.7)
                Text(title).font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

struct AppRow: View {
    let item: OverviewProject

    var body: some View {
        HStack(spacing: 12) {
            Circle().fill(item.app.running ? Color.green : Color.gray).frame(width: 10, height: 10)
                .shadow(color: item.app.running ? .green.opacity(0.6) : .clear, radius: 4)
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

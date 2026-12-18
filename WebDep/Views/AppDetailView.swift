import SwiftUI

struct AppDetailView: View {
    let item: OverviewProject

    var body: some View {
        List {
            Section("Status") {
                LabeledContent("State", value: item.app.running ? "Running" : "Stopped")
                if let cpu = item.app.cpuPct { LabeledContent("CPU", value: String(format: "%.1f%%", cpu)) }
                if let mem = item.app.memoryFormatted { LabeledContent("Memory", value: mem) }
                if let disk = item.app.diskFormatted { LabeledContent("Disk", value: disk) }
                if let ms = item.app.startedAt, item.app.running {
                    LabeledContent("Started") {
                        Text(Date(timeIntervalSince1970: Double(ms) / 1000), style: .relative)
                    }
                }
            }
            Section("Details") {
                if let kind = item.project.projectKind { LabeledContent("Kind", value: kind) }
                if let type = item.project.projectType { LabeledContent("Type", value: type) }
                if let branch = item.project.branch, !branch.isEmpty { LabeledContent("Branch", value: branch) }
                if let sha = item.project.deployedSha, !sha.isEmpty { LabeledContent("Deployed", value: String(sha.prefix(8))) }
                if let port = item.project.port { LabeledContent("Port", value: String(port)) }
                ForEach(item.project.domains ?? [], id: \.self) { LabeledContent("Domain", value: $0) }
            }
            Section {
                NavigationLink("Logs") { LogsView(projectID: item.id, title: item.project.name) }
            }
        }
        .navigationTitle(item.project.name)
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct LogsView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var stream = LogStream()

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 2) {
                    ForEach(stream.lines) { line in
                        Text(line.message)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(color(for: line.level))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(line.id)
                    }
                }
                .padding(.horizontal, 10)
            }
            .onChange(of: stream.lines.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .overlay { if stream.lines.isEmpty { placeholder } }
        .navigationTitle("\(title) logs")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { statusLabel }
        }
        .task {
            guard let client = model.client else { return }
            await stream.run(client: client, projectID: projectID)
        }
    }

    @ViewBuilder private var placeholder: some View {
        switch stream.state {
        case .connecting, .reconnecting: ProgressView()
        case .live: Text("No log lines yet.").foregroundStyle(.secondary)
        case .ended(let reason): Text(reason).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var statusLabel: some View {
        switch stream.state {
        case .live: Label("Live", systemImage: "circle.fill").font(.caption).foregroundStyle(.green)
        case .connecting, .reconnecting: Label("Connecting", systemImage: "circle.dotted").font(.caption).foregroundStyle(.orange)
        case .ended: Label("Stopped", systemImage: "circle").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func color(for level: String) -> Color {
        switch level.lowercased() {
        case "error", "fatal": return .red
        case "warn", "warning": return .orange
        default: return .primary
        }
    }
}

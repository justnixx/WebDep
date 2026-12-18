import SwiftUI

enum AppAction: String, Identifiable {
    case start, stop, restart, deploy, backup

    var id: String { rawValue }

    var title: String {
        switch self {
        case .start: "Start"
        case .stop: "Stop"
        case .restart: "Restart"
        case .deploy: "Deploy latest"
        case .backup: "Back up now"
        }
    }

    var icon: String {
        switch self {
        case .start: "play.fill"
        case .stop: "stop.fill"
        case .restart: "arrow.clockwise"
        case .deploy: "arrow.up.circle"
        case .backup: "externaldrive.badge.plus"
        }
    }

    /// Actions that interrupt or replace the running app ask first and need Face ID.
    var isGuarded: Bool { self == .stop || self == .restart || self == .deploy }

    func send(_ client: APIClient, projectID: Int) async throws {
        let base = "/api/projects/\(projectID)"
        switch self {
        case .start, .stop, .restart, .deploy:
            try await client.send("POST", "\(base)/\(rawValue)")
        case .backup:
            try await client.send("POST", "\(base)/backup", body: ["note": "Backup from the iOS app"])
        }
    }

    var doneMessage: String {
        switch self {
        case .start: "Start sent."
        case .stop: "Stopped."
        case .restart: "Restart sent."
        case .deploy: "Deployment started. Follow it in the logs."
        case .backup: "Backup started."
        }
    }
}

struct AppDetailView: View {
    @Environment(AppModel.self) private var model
    @State private var item: OverviewProject
    @State private var pending: AppAction?
    @State private var busy = false
    @State private var notice: String?
    @State private var failure: String?

    init(item: OverviewProject) {
        _item = State(initialValue: item)
    }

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
            Section("Actions") {
                if item.app.running {
                    actionButton(.restart)
                    actionButton(.stop)
                } else {
                    actionButton(.start)
                }
                if hasRepository { actionButton(.deploy) }
                actionButton(.backup)
                if let notice { Text(notice).font(.footnote).foregroundStyle(.green) }
                if let failure { Text(failure).font(.footnote).foregroundStyle(.red) }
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
                NavigationLink("Backups") { BackupsView(projectID: item.id, title: item.project.name) }
            }
        }
        .navigationTitle(item.project.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            pending.map { "\($0.title) \(item.project.name)?" } ?? "",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible
        ) {
            if let action = pending {
                Button(action.title, role: action == .stop ? .destructive : nil) { run(action) }
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                await refresh()
            }
        }
    }

    private var hasRepository: Bool {
        !(item.project.repoUrl ?? "").trimmingCharacters(in: .whitespaces).isEmpty
    }

    private func actionButton(_ action: AppAction) -> some View {
        Button {
            if action.isGuarded { pending = action } else { run(action) }
        } label: {
            Label(action.title, systemImage: action.icon)
        }
        .disabled(busy)
    }

    private func run(_ action: AppAction) {
        guard !busy else { return }
        busy = true
        notice = nil
        failure = nil
        Task {
            defer { busy = false }
            if action.isGuarded, !(await model.authenticate(reason: "\(action.title) \(item.project.name)")) {
                failure = "Not confirmed."
                return
            }
            do {
                let id = item.id
                try await model.call { try await action.send($0, projectID: id) }
                notice = action.doneMessage
                try? await Task.sleep(for: .seconds(2))
                await refresh()
            } catch {
                failure = error.localizedDescription
            }
        }
    }

    private func refresh() async {
        guard let overview = try? await model.call({ try await $0.get(Overview.self, "/api/overview") }),
              let fresh = overview.projects.first(where: { $0.id == item.id }) else { return }
        item = fresh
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

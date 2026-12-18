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
        Screen {
            Card {
                HStack(spacing: 14) {
                    IconTile(systemName: "square.stack.3d.up.fill", tint: item.app.running ? Brand.blue : .gray)
                        .scaleEffect(1.25)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.project.name).font(.title3.bold())
                        HStack(spacing: 6) {
                            StatusDot(color: item.app.running ? .green : .gray, glow: item.app.running)
                            Text(item.app.running ? "Running" : "Stopped").font(.subheadline).foregroundStyle(.secondary)
                            if let ms = item.app.startedAt, item.app.running {
                                Text("· \(Date(timeIntervalSince1970: Double(ms) / 1000), style: .relative)")
                                    .font(.subheadline).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Spacer()
                }
            }

            if item.app.cpuPct != nil || item.app.memoryFormatted != nil || item.app.diskFormatted != nil {
                HStack(spacing: 12) {
                    if let cpu = item.app.cpuPct { StatTile(title: "CPU", value: String(format: "%.1f%%", cpu), icon: "cpu", tint: Brand.cyan) }
                    if let mem = item.app.memoryFormatted { StatTile(title: "Memory", value: mem, icon: "memorychip", tint: Brand.blue) }
                    if let disk = item.app.diskFormatted { StatTile(title: "Disk", value: disk, icon: "internaldrive", tint: .indigo) }
                }
            }

            if let notice { NoticeBanner(text: notice) }
            if let failure { ErrorBanner(text: failure) }

            VStack(spacing: 10) {
                HStack(spacing: 10) {
                    if item.app.running {
                        actionButton(.restart)
                        actionButton(.stop, tint: .red)
                    } else {
                        actionButton(.start)
                    }
                }
                HStack(spacing: 10) {
                    if hasRepository { actionButton(.deploy) }
                    actionButton(.backup)
                }
            }

            Card {
                VStack(spacing: 10) {
                    if let kind = item.project.projectKind { InfoRow(label: "Kind", value: kind.capitalized) }
                    if let type = item.project.projectType { InfoRow(label: "Type", value: type) }
                    if let branch = item.project.branch, !branch.isEmpty { InfoRow(label: "Branch", value: branch) }
                    if let sha = item.project.deployedSha, !sha.isEmpty { InfoRow(label: "Deployed", value: String(sha.prefix(8))) }
                    if let port = item.project.port { InfoRow(label: "Port", value: String(port)) }
                    ForEach(item.project.domains ?? [], id: \.self) { InfoRow(label: "Domain", value: $0) }
                }
            }

            VStack(spacing: 10) {
                NavigationLink { LogsView(projectID: item.id, title: item.project.name) } label: {
                    LinkRow(icon: "text.alignleft", title: "Logs")
                }
                NavigationLink { BackupsView(projectID: item.id, title: item.project.name) } label: {
                    LinkRow(icon: "externaldrive", title: "Backups")
                }
                NavigationLink { EnvVarsView(projectID: item.id, title: item.project.name) } label: {
                    LinkRow(icon: "key.horizontal", title: "Environment")
                }
                NavigationLink { ReleasesView(projectID: item.id, title: item.project.name) } label: {
                    LinkRow(icon: "clock.arrow.circlepath", title: "Releases")
                }
                NavigationLink {
                    AppSettingsView(projectID: item.id, name: item.project.name)
                } label: {
                    LinkRow(icon: "slider.horizontal.3", title: "Settings")
                }
            }
            .buttonStyle(.plain)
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

    private func actionButton(_ action: AppAction, tint: Color = Brand.blue) -> some View {
        Button {
            if action.isGuarded { pending = action } else { run(action) }
        } label: {
            Label(action.title, systemImage: action.icon)
        }
        .buttonStyle(ActionButtonStyle(tint: tint))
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
            .scrollIndicators(.hidden)
            .onChange(of: stream.lines.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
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

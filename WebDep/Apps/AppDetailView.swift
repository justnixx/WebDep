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
    @State private var editing = false

    init(item: OverviewProject) {
        _item = State(initialValue: item)
    }

    var body: some View {
        Screen {
            header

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

            let id = item.id
            let name = item.project.name
            VStack(spacing: Spacing.s + 2) {
                NavigationLink { LogsView(projectID: id, title: name) } label: { LinkRow(icon: "text.alignleft", title: "Logs") }
                NavigationLink { FilesView(projectID: id, title: name) } label: { LinkRow(icon: "folder", title: "Files") }
                NavigationLink { BackupsView(projectID: id, title: name) } label: { LinkRow(icon: "externaldrive", title: "Backups") }
                DisclosureGroup("More") {
                    VStack(spacing: Spacing.s + 2) {
                        NavigationLink { DeploymentsView(projectID: id, title: name) } label: { LinkRow(icon: "shippingbox", title: "Deployments") }
                        NavigationLink { ReleasesView(projectID: id, title: name) } label: { LinkRow(icon: "clock.arrow.circlepath", title: "Releases") }
                        NavigationLink { ConsoleView(projectID: id) } label: { LinkRow(icon: "terminal", title: "Console") }
                        NavigationLink { CommitsView(projectID: id, title: name) } label: { LinkRow(icon: "arrow.triangle.branch", title: "Commits") }
                        NavigationLink { GitAccessView(projectID: id, slug: item.project.slug) } label: { LinkRow(icon: "key.viewfinder", title: "Git and webhook") }
                        NavigationLink { JSONScreen(title: "Dependencies", path: "/api/projects/\(id)/dependencies") } label: { LinkRow(icon: "shippingbox.and.arrow.backward", title: "Dependencies") }
                        NavigationLink { EnvVarsView(projectID: id, title: name) } label: { LinkRow(icon: "key.horizontal", title: "Environment") }
                        Button { editing = true } label: { LinkRow(icon: "pencil", title: "Edit app") }
                        NavigationLink { AppNetworkView(projectID: id) } label: { LinkRow(icon: "network", title: "Network and domains") }
                        NavigationLink { AppMoveView(projectID: id, name: name) } label: { LinkRow(icon: "arrow.left.arrow.right", title: "Move to another node") }
                        NavigationLink { AppAccessView(scope: "project", id: id) } label: { LinkRow(icon: "person.2", title: "Who can access") }
                        NavigationLink { AppSettingsView(projectID: id, name: name) } label: { LinkRow(icon: "slider.horizontal.3", title: "Limits and more") }
                    }
                    .padding(.top, Spacing.s)
                }
                .appText(.subheadStrong)
                .padding(Spacing.m + Spacing.xxs)
                .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        .sheet(isPresented: $editing) { AppEditView(projectID: item.id) { await refresh() } }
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

    private var kind: Kind { Kind(project: item.project) }

    @ViewBuilder private var header: some View {
        BentoTile {
            HStack {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(item.project.name).appText(.title)
                    Text(kind.singular).appText(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                StatusPill(text: item.app.running ? "Running" : "Stopped", state: item.app.running ? .good : .warn)
            }
            if let ms = item.app.startedAt, item.app.running {
                Text("Up for \(Date(timeIntervalSince1970: Double(ms) / 1000), style: .relative)").appText(.caption).foregroundStyle(.secondary)
            }
        }
        if item.app.running {
            BentoTile(title: "CPU", icon: "cpu") {
                BigNumber(value: item.app.cpuPct.map { String(format: "%.0f", $0) } ?? "–", unit: "%")
                LineSpark(values: MetricHistory.shared.series("app.cpu.\(item.id)"), ceiling: 100, height: 56)
            }
            HStack(spacing: Spacing.s + 2) {
                BentoTile(title: "Memory", icon: "memorychip") { BigNumber(value: item.app.memoryFormatted ?? "–") }
                BentoTile(title: "Disk", icon: "internaldrive") { BigNumber(value: item.app.diskFormatted ?? "–") }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        if kind == .game, let host = item.project.domains?.first {
            BentoTile(title: "Join address", icon: "gamecontroller") {
                HStack {
                    Text(verbatim: item.project.port.map { "\(host):\($0)" } ?? host).appText(.bodyMedium).textSelection(.enabled)
                    Spacer()
                    Button { UIPasteboard.general.string = item.project.port.map { "\(host):\($0)" } ?? host } label: { Image(systemName: "doc.on.doc") }
                        .accessibilityLabel("Copy join address")
                }
            }
        } else if kind == .website, let host = item.project.domains?.first, let url = URL(string: "https://\(host)") {
            BentoTile(title: "Address", icon: "globe") {
                Link(destination: url) { Text(host).appText(.bodyMedium) }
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
        MetricHistory.shared.record("app.cpu.\(fresh.id)", fresh.app.cpuPct)
    }
}

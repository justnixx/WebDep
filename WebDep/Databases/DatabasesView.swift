import SwiftUI

struct DatabasesView: View {
    @Environment(AppModel.self) private var model
    @State private var databases: [ManagedDB]?
    @State private var error: String?
    @State private var creating = false

    var body: some View {
        Screen {
            AsyncContent(value: databases, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No databases yet", emptyIcon: "cylinder", emptyMessage: "Tap + to create your first one.", retry: { await load() }) {
                databases in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(databases) { db in
                        NavigationLink(value: db.id) {
                            BentoTile {
                                HStack(spacing: Spacing.m) {
                                    IconTile(systemName: "cylinder.split.1x2.fill", tint: db.isRunning ? Brand.blue : .gray)
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(db.name).appText(.bodyMedium)
                                        Text(db.engine.capitalized + (db.diskFormatted.map { " · \($0)" } ?? ""))
                                            .appText(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: Spacing.s)
                                    StatusPill(text: db.isRunning ? "Running" : db.status.capitalized, state: db.isRunning ? .good : .warn)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Databases")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    creating = true
                } label: {
                    Image(systemName: "plus")
                }
                .accessibilityLabel("New database")
            }
        }
        .sheet(isPresented: $creating) { DatabaseCreateSheet { await load() } }
        .navigationDestination(for: Int.self) { id in
            if let db = databases?.first(where: { $0.id == id }) { DatabaseDetailView(database: db) }
        }
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(10))
            }
        }
    }

    private func load() async {
        do {
            databases = try await model.call { try await $0.get([ManagedDB].self, "/api/databases") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

enum DBAction: String {
    case start, stop, restart

    var title: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .start: "play.fill"
        case .stop: "stop.fill"
        case .restart: "arrow.clockwise"
        }
    }
    /// Stopping or restarting drops live connections, so both ask first and need Face ID.
    var isGuarded: Bool { self != .start }
}

struct DatabaseDetailView: View {
    @Environment(AppModel.self) private var model
    @State private var database: ManagedDB
    @State private var pending: DBAction?
    @State private var busy = false
    @State private var notice: String?
    @State private var failure: String?

    init(database: ManagedDB) { _database = State(initialValue: database) }

    var body: some View {
        Screen {
            BentoTile {
                HStack {
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(database.name).appText(.title)
                        Text(database.engine.capitalized).appText(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer()
                    StatusPill(text: database.isRunning ? "Running" : database.status.capitalized, state: database.isRunning ? .good : .warn)
                }
                if let ms = database.startedAt, database.isRunning {
                    Text("Up for \(epochDate(ms), style: .relative)").appText(.caption).foregroundStyle(.secondary)
                }
            }
            HStack(spacing: Spacing.s + 2) {
                BentoTile(title: "Size on disk", icon: "internaldrive") { BigNumber(value: database.diskFormatted ?? "–") }
                BentoTile(title: "Port", icon: "number") { BigNumber(value: String(database.port)) }
            }
            .fixedSize(horizontal: false, vertical: true)

            if let notice { NoticeBanner(text: notice) }
            if let failure { ErrorBanner(text: failure) }

            HStack(spacing: 10) {
                if database.isRunning {
                    button(.restart)
                    button(.stop, tint: .red)
                } else {
                    button(.start)
                }
            }

            DisclosureGroup("Details") {
                VStack(spacing: Spacing.s + 2) {
                    if let d = database.domain, !d.isEmpty { InfoRow(label: "Host", value: d) }
                    if let name = database.dbName, !name.isEmpty { InfoRow(label: "Database", value: name) }
                    if let user = database.dbUser, !user.isEmpty { InfoRow(label: "User", value: user) }
                    if let mode = database.accessMode, !mode.isEmpty { InfoRow(label: "Access", value: mode.capitalized) }
                    if let app = database.linkedProjectName, !app.isEmpty { InfoRow(label: "Linked app", value: app) }
                }
                .padding(.top, Spacing.s)
            }
            .appText(.subheadStrong)
            .padding(Spacing.m + Spacing.xxs)
            .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
            Text("Passwords and connection strings are not shown in the app. Open the panel in a browser to see them.")
                .appText(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)

            VStack(spacing: 10) {
                NavigationLink {
                    DatabaseBackupsView(database: database)
                } label: {
                    LinkRow(icon: "externaldrive", title: "Backups")
                }
                NavigationLink {
                    DatabaseLogsView(database: database)
                } label: {
                    LinkRow(icon: "text.alignleft", title: "Logs")
                }
                NavigationLink {
                    DatabaseLimitsView(database: database)
                } label: {
                    LinkRow(icon: "gauge.with.dots.needle.33percent", title: "Limits")
                }
            }
            .buttonStyle(.plain)
        }
        .navigationTitle(database.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            pending.map { "\($0.title) \(database.name)?" } ?? "",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible
        ) {
            if let action = pending {
                Button(action.title, role: action == .stop ? .destructive : nil) { run(action) }
            }
        } message: {
            Text("Apps using this database lose their connection while it is down.")
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                await refresh()
            }
        }
    }

    private func button(_ action: DBAction, tint: Color = Brand.blue) -> some View {
        Button {
            if action.isGuarded { pending = action } else { run(action) }
        } label: {
            Label(action.title, systemImage: action.icon)
        }
        .buttonStyle(ActionButtonStyle(tint: tint))
        .disabled(busy)
    }

    private func run(_ action: DBAction) {
        guard !busy else { return }
        busy = true
        notice = nil
        failure = nil
        Task {
            defer { busy = false }
            if action.isGuarded, !(await model.authenticate(reason: "\(action.title) \(database.name)")) {
                failure = "Not confirmed."
                return
            }
            do {
                let id = database.id
                try await model.call { try await $0.send("POST", "/api/databases/\(id)/\(action.rawValue)") }
                notice = "\(action.title) sent."
                try? await Task.sleep(for: .seconds(2))
                await refresh()
            } catch {
                failure = describe(error)
            }
        }
    }

    private func refresh() async {
        guard let list = try? await model.call({ try await $0.get([ManagedDB].self, "/api/databases") }),
            let fresh = list.first(where: { $0.id == database.id })
        else { return }
        database = fresh
    }
}

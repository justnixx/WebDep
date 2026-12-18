import SwiftUI

struct DatabasesView: View {
    @Environment(AppModel.self) private var model
    @State private var databases: [ManagedDB]?
    @State private var error: String?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let databases, !databases.isEmpty {
                VStack(spacing: 10) {
                    ForEach(databases) { db in
                        NavigationLink(value: db.id) {
                            Card {
                                HStack(spacing: 12) {
                                    IconTile(systemName: "cylinder.split.1x2.fill", tint: db.isRunning ? Brand.blue : .gray)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(db.name).font(.body.weight(.semibold))
                                        Text("\(db.engine.capitalized) · port \(db.port)")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 4) {
                                        Badge(text: db.isRunning ? "Running" : db.status.capitalized,
                                              tint: db.isRunning ? .green : .gray)
                                        if let disk = db.diskFormatted {
                                            Text(disk).font(.caption2).foregroundStyle(.secondary)
                                        }
                                    }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            } else if databases != nil {
                Card { Text("No databases yet.").foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("Databases")
        .navigationDestination(for: Int.self) { id in
            if let db = databases?.first(where: { $0.id == id }) { DatabaseDetailView(database: db) }
        }
        .refreshable { await load() }
        .overlay { if databases == nil && error == nil { ProgressView() } }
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
            Card {
                HStack(spacing: 14) {
                    IconTile(systemName: "cylinder.split.1x2.fill", tint: database.isRunning ? Brand.blue : .gray)
                        .scaleEffect(1.25)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(database.name).font(.title3.bold())
                        HStack(spacing: 6) {
                            StatusDot(color: database.isRunning ? .green : .gray, glow: database.isRunning)
                            Text(database.isRunning ? "Running" : database.status.capitalized)
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                }
            }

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

            Card {
                VStack(spacing: 10) {
                    InfoRow(label: "Engine", value: database.engine.capitalized)
                    InfoRow(label: "Port", value: String(database.port))
                    if let d = database.domain, !d.isEmpty { InfoRow(label: "Host", value: d) }
                    if let name = database.dbName, !name.isEmpty { InfoRow(label: "Database", value: name) }
                    if let user = database.dbUser, !user.isEmpty { InfoRow(label: "User", value: user) }
                    if let mode = database.accessMode, !mode.isEmpty { InfoRow(label: "Access", value: mode.capitalized) }
                    if let disk = database.diskFormatted { InfoRow(label: "Disk", value: disk) }
                    if let app = database.linkedProjectName, !app.isEmpty { InfoRow(label: "Linked app", value: app) }
                    if let ms = database.startedAt, database.isRunning {
                        InfoRow(label: "Started", value: epochDate(ms).formatted(.relative(presentation: .named)))
                    }
                }
            }
            Text("Passwords and connection strings are not shown in the app. Open the panel in a browser to see them.")
                .font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)

            VStack(spacing: 10) {
                NavigationLink { DatabaseBackupsView(database: database) } label: {
                    LinkRow(icon: "externaldrive", title: "Backups")
                }
                NavigationLink { DatabaseLogsView(database: database) } label: {
                    LinkRow(icon: "text.alignleft", title: "Logs")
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
              let fresh = list.first(where: { $0.id == database.id }) else { return }
        database = fresh
    }
}

struct LinkRow: View {
    let icon: String
    let title: String

    var body: some View {
        Card {
            HStack(spacing: 12) {
                IconTile(systemName: icon)
                Text(title).font(.body.weight(.medium))
                Spacer()
                Image(systemName: "chevron.right").font(.footnote.bold()).foregroundStyle(.tertiary)
            }
        }
    }
}

struct DatabaseBackupsView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var items: [DBBackupItem]?
    @State private var error: String?
    @State private var starting = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            Button { start() } label: {
                Label("Back up now", systemImage: "externaldrive.badge.plus")
            }
            .buttonStyle(ActionButtonStyle())
            .disabled(starting || !database.isRunning)
            if !database.isRunning {
                Text("Start the database to take a backup.").font(.footnote).foregroundStyle(.secondary)
            }
            if let items, !items.isEmpty {
                VStack(spacing: 10) {
                    ForEach(items) { item in
                        Card {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(item.note.isEmpty ? "Backup" : item.note).font(.body.weight(.medium)).lineLimit(1)
                                    if item.locked { Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary) }
                                    Spacer()
                                    badge(item)
                                }
                                Text("\(epochDate(item.ts).formatted(date: .abbreviated, time: .shortened)) · \(formatBytes(Double(item.size)))")
                                    .font(.caption).foregroundStyle(.secondary)
                                if item.status == "failed", let e = item.error, !e.isEmpty {
                                    Text(e).font(.caption).foregroundStyle(.red)
                                }
                            }
                        }
                    }
                }
            } else if items != nil {
                Card { Text("No backups yet.").foregroundStyle(.secondary) }
            }
            Text("Restoring and deleting backups is done from the panel.")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .navigationTitle("Backups")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .overlay { if items == nil && error == nil { ProgressView() } }
        .task {
            while !Task.isCancelled {
                await load()
                let building = items?.contains { $0.status == "running" } ?? false
                try? await Task.sleep(for: .seconds(building ? 3 : 20))
            }
        }
    }

    @ViewBuilder private func badge(_ item: DBBackupItem) -> some View {
        switch item.status {
        case "running": ProgressView().controlSize(.small)
        case "failed": Badge(text: "Failed", tint: .red)
        default: Badge(text: "Complete", tint: .green)
        }
    }

    private func load() async {
        do {
            let id = database.id
            items = try await model.call { try await $0.get(DBBackupList.self, "/api/databases/\(id)/backups") }.items
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func start() {
        starting = true
        Task {
            defer { starting = false }
            do {
                let id = database.id
                try await model.call {
                    try await $0.send("POST", "/api/databases/\(id)/backup", body: ["note": "Backup from the iOS app"])
                }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct DatabaseLogsView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var entries: [DBLogEntry]?
    @State private var error: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 3) {
                    ForEach(entries ?? []) { entry in
                        Text(entry.message)
                            .font(.system(size: 12, design: .monospaced))
                            .foregroundStyle(color(entry.level))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .id(entry.id)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .scrollIndicators(.hidden)
            .onChange(of: entries?.last?.id) { _, last in
                if let last { proxy.scrollTo(last, anchor: .bottom) }
            }
        }
        .background(Color(.systemGroupedBackground).ignoresSafeArea())
        .overlay {
            if let error { ErrorBanner(text: error).padding() }
            else if entries == nil { ProgressView() }
            else if entries?.isEmpty == true { Text("No log lines yet.").foregroundStyle(.secondary) }
        }
        .navigationTitle("Logs")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func color(_ level: String) -> Color {
        switch level.lowercased() {
        case "error", "fatal", "panic": .red
        case "warn", "warning": .orange
        default: .primary
        }
    }

    private func load() async {
        do {
            let id = database.id
            let logs = try await model.call { try await $0.get(DBLogs.self, "/api/databases/\(id)/logs") }
            entries = (logs.entries ?? []).sorted { $0.ts < $1.ts }.suffix(400).map { $0 }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

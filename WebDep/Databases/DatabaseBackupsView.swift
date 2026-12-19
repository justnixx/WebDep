import SwiftUI

struct DatabaseBackupsView: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var items: [DBBackupItem]?
    @State private var error: String?
    @State private var starting = false
    @State private var notice: String?
    @State private var pendingRestore: DBBackupItem?
    @State private var pendingDelete: DBBackupItem?
    @State private var shareURL: URL?

    var body: some View {
        Screen {
            Button {
                start()
            } label: {
                Label("Back up now", systemImage: "externaldrive.badge.plus")
            }
            .buttonStyle(ActionButtonStyle())
            .disabled(starting || !database.isRunning)
            if !database.isRunning {
                Text("Start the database to take a backup.").appText(.footnote).foregroundStyle(.secondary)
            }
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No backups yet", emptyIcon: "externaldrive", emptyMessage: "Start the database and back up now.", retry: { await load() }) {
                items in
                VStack(spacing: 10) {
                    ForEach(items) { item in
                        Card {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(item.note.isEmpty ? "Backup" : item.note).appText(.bodyMedium).lineLimit(1)
                                    if item.locked { Image(systemName: "lock.fill").appText(.caption).foregroundStyle(.secondary) }
                                    Spacer()
                                    badge(item)
                                    if item.status == "complete" {
                                        Menu {
                                            Button { pendingRestore = item } label: { Label("Restore", systemImage: "arrow.counterclockwise") }
                                            Button { download(item) } label: { Label("Download", systemImage: "arrow.down.circle") }
                                            Button { setLock(item, !item.locked) } label: { Label(item.locked ? "Unlock" : "Lock", systemImage: item.locked ? "lock.open" : "lock") }
                                            if !item.locked {
                                                Button(role: .destructive) { pendingDelete = item } label: { Label("Delete", systemImage: "trash") }
                                            }
                                        } label: {
                                            Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).accessibilityLabel("More actions")
                                        }
                                    }
                                }
                                Text("\(epochDate(item.ts).formatted(date: .abbreviated, time: .shortened)) · \(formatBytes(Double(item.size)))")
                                    .appText(.caption).foregroundStyle(.secondary)
                                if item.status == "failed", let e = item.error, !e.isEmpty {
                                    Text(e).appText(.caption).foregroundStyle(.red)
                                }
                            }
                        }
                    }
                }
            }
            if let notice { NoticeBanner(text: notice) }
        }
        .navigationTitle("Backups")
        .navigationBarTitleDisplayMode(.inline)
        .confirmAlert("Restore this backup?", isPresented: Binding(get: { pendingRestore != nil }, set: { if !$0 { pendingRestore = nil } }), titleVisibility: .visible) {
            if let b = pendingRestore { Button("Restore", role: .destructive) { restore(b) } }
        } message: {
            Text("This replaces everything in the database with the backup. Apps using it may restart.")
        }
        .confirmAlert("Delete this backup?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let b = pendingDelete { Button("Delete", role: .destructive) { remove(b) } }
        } message: {
            Text("This cannot be undone.")
        }
        .sheet(item: $shareURL) { ShareSheet(url: $0) }
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                let building = items?.contains { $0.status == "running" } ?? false
                await store.tick(building ? 3 : 20)
            }
        }
    }

    @ViewBuilder private func badge(_ item: DBBackupItem) -> some View {
        switch item.status {
        case "running": ProgressView().controlSize(.small)
        case "failed": StatusPill(text: "Failed", state: .bad)
        default: StatusPill(text: "Complete", state: .good)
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

    private func restore(_ b: DBBackupItem) {
        Task {
            guard await model.authenticate(reason: "Restore \(database.name)") else { return }
            do {
                let id = database.id
                try await model.call { try await $0.send("POST", "/api/databases/\(id)/backups/restore", body: ["backupId": b.id]) }
                notice = "Restore started."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func download(_ b: DBBackupItem) {
        Task {
            guard await model.authenticate(reason: "Download a database backup") else { return }
            do {
                let id = database.id
                shareURL = try await model.call { try await $0.download("/api/databases/\(id)/backups/\(b.id)/download", fallbackName: "db-backup-\(b.id).sql.gz") }
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func setLock(_ b: DBBackupItem, _ locked: Bool) {
        Task {
            do {
                let id = database.id
                try await model.call { try await $0.send("PUT", "/api/databases/\(id)/backups/\(b.id)/lock", body: ["locked": locked]) }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove(_ b: DBBackupItem) {
        Task {
            guard await model.authenticate(reason: "Delete a backup of \(database.name)") else { return }
            do {
                let id = database.id
                try await model.call { try await $0.send("DELETE", "/api/databases/\(id)/backups/\(b.id)") }
                await load()
            } catch {
                self.error = describe(error)
            }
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

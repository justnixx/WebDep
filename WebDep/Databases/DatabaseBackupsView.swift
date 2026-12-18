import SwiftUI

struct DatabaseBackupsView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var items: [DBBackupItem]?
    @State private var error: String?
    @State private var starting = false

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
            Text("Restoring and deleting backups is done from the panel.")
                .appText(.footnote).foregroundStyle(.secondary)
        }
        .navigationTitle("Backups")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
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

import SwiftUI

struct BackupsView: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var backups: [BackupItem]?
    @State private var error: String?
    @State private var starting = false
    @State private var notice: String?
    @State private var pendingRestore: BackupItem?
    @State private var pendingDelete: BackupItem?
    @State private var shareURL: URL?

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            Button {
                startBackup()
            } label: {
                Label("Back up now", systemImage: "externaldrive.badge.plus")
            }
            .buttonStyle(ActionButtonStyle())
            .disabled(starting)
            AsyncContent(value: backups, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No backups yet", emptyIcon: "externaldrive", emptyMessage: "Back up now to create one.", retry: { await load() }) { backups in
                VStack(spacing: 10) {
                    ForEach(backups) { item in
                        Card {
                            HStack(alignment: .top) {
                                BackupRow(backup: item)
                                if item.status == "complete" {
                                    Menu {
                                        Button {
                                            pendingRestore = item
                                        } label: {
                                            Label("Restore", systemImage: "arrow.counterclockwise")
                                        }
                                        Button { download(item) } label: { Label("Download", systemImage: "arrow.down.circle") }
                                        Button {
                                            setLock(item, !item.locked)
                                        } label: {
                                            Label(item.locked ? "Unlock" : "Lock", systemImage: item.locked ? "lock.open" : "lock")
                                        }
                                        if !item.locked {
                                            Button(role: .destructive) {
                                                pendingDelete = item
                                            } label: {
                                                Label("Delete", systemImage: "trash")
                                            }
                                        }
                                    } label: {
                                        Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).padding(.leading, 6).accessibilityLabel("More actions")
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("\(title) backups")
        .navigationBarTitleDisplayMode(.inline)
        .confirmAlert("Restore this backup?", isPresented: Binding(get: { pendingRestore != nil }, set: { if !$0 { pendingRestore = nil } }), titleVisibility: .visible) {
            if let b = pendingRestore { Button("Restore", role: .destructive) { restore(b) } }
        } message: {
            Text("This replaces the app's files and environment with the backup. An undo copy is kept for a day.")
        }
        .confirmAlert("Delete this backup?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let b = pendingDelete { Button("Delete", role: .destructive) { remove(b) } }
        } message: {
            Text("This cannot be undone.")
        }
        .sheet(item: $shareURL) { ShareSheet(url: $0) }
        .refreshable { await load() }
        .task {
            // Poll faster while a backup is being built.
            while !Task.isCancelled {
                await load()
                let building = backups?.contains { $0.status == "running" } ?? false
                await store.tick(building ? 3 : 20)
            }
        }
    }

    private func load() async {
        do {
            let id = projectID
            backups = try await model.call { try await $0.get([BackupItem].self, "/api/projects/\(id)/backups") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func restore(_ b: BackupItem) {
        Task {
            guard await model.authenticate(reason: "Restore \(title)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/backups/restore", body: ["backupId": b.id]) }
                notice = "Restore started. The app restarts when it finishes."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    /// The archive holds the app's environment variables, so it needs Face ID first.
    private func download(_ b: BackupItem) {
        Task {
            guard await model.authenticate(reason: "Download a backup of \(title)") else { return }
            do {
                let id = projectID
                shareURL = try await model.call { try await $0.download("/api/projects/\(id)/backups/\(b.id)/download", fallbackName: "backup-\(b.id).tar.gz") }
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func setLock(_ b: BackupItem, _ locked: Bool) {
        Task {
            do {
                let id = projectID
                try await model.call { try await $0.send("PUT", "/api/projects/\(id)/backups/\(b.id)/lock", body: ["locked": locked]) }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove(_ b: BackupItem) {
        Task {
            guard await model.authenticate(reason: "Delete a backup of \(title)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)/backups/\(b.id)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func startBackup() {
        starting = true
        Task {
            defer { starting = false }
            do {
                try await model.call {
                    try await AppAction.backup.send($0, projectID: projectID)
                }
                await load()
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

struct BackupRow: View {
    let backup: BackupItem

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(backup.note.isEmpty ? "Backup" : backup.note).lineLimit(1)
                if backup.locked { Image(systemName: "lock.fill").appText(.caption).foregroundStyle(.secondary) }
                Spacer()
                statusBadge
            }
            Text("\(backup.date.formatted(date: .abbreviated, time: .shortened)) · \(ByteCountFormatter.string(fromByteCount: Int64(backup.size), countStyle: .file))")
                .appText(.caption).foregroundStyle(.secondary)
            if backup.status == "failed", let error = backup.error, !error.isEmpty {
                Text(error).appText(.caption).foregroundStyle(.red)
            }
        }
    }

    @ViewBuilder private var statusBadge: some View {
        switch backup.status {
        case "running": ProgressView().controlSize(.small)
        case "failed": Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        default: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        }
    }
}

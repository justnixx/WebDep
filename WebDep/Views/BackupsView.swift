import SwiftUI

struct BackupsView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var backups: [BackupItem]?
    @State private var error: String?
    @State private var starting = false

    var body: some View {
        List {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            Section {
                Button {
                    startBackup()
                } label: {
                    Label("Back up now", systemImage: "externaldrive.badge.plus")
                }
                .disabled(starting)
            }
            Section("Backups") {
                if let backups, !backups.isEmpty {
                    ForEach(backups) { BackupRow(backup: $0) }
                } else if backups != nil {
                    Text("No backups yet.").foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("\(title) backups")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .overlay { if backups == nil && error == nil { ProgressView() } }
        .task {
            // Poll faster while a backup is being built.
            while !Task.isCancelled {
                await load()
                let building = backups?.contains { $0.status == "running" } ?? false
                try? await Task.sleep(for: .seconds(building ? 3 : 20))
            }
        }
    }

    private func load() async {
        do {
            let id = projectID
            backups = try await model.call { try await $0.get([BackupItem].self, "/api/projects/\(id)/backups") }
            error = nil
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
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
                if backup.locked { Image(systemName: "lock.fill").font(.caption).foregroundStyle(.secondary) }
                Spacer()
                statusBadge
            }
            Text("\(backup.date.formatted(date: .abbreviated, time: .shortened)) · \(ByteCountFormatter.string(fromByteCount: Int64(backup.size), countStyle: .file))")
                .font(.caption).foregroundStyle(.secondary)
            if backup.status == "failed", let error = backup.error, !error.isEmpty {
                Text(error).font(.caption).foregroundStyle(.red)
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

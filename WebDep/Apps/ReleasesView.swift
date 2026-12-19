import SwiftUI

struct ReleasesView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var releases: [ReleaseItem]?
    @State private var error: String?
    @State private var notice: String?
    @State private var pending: ReleaseItem?

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            Button { snapshot() } label: { Label("Save a snapshot now", systemImage: "camera") }
                .buttonStyle(ActionButtonStyle())
            AsyncContent(
                value: releases, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No releases yet", emptyIcon: "clock.arrow.circlepath", emptyMessage: "Deploy the app to create the first release.",
                retry: { await load() }
            ) { releases in
                VStack(spacing: 10) {
                    ForEach(releases) { rel in
                        Card {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(rel.shortSha).appText(.monoStrong)
                                    StatusPill(text: rel.isCurrent ? "Live" : rel.status.capitalized, state: rel.isCurrent ? .good : .idle)
                                    Spacer()
                                    Text(epochDate(rel.createdAt).formatted(date: .abbreviated, time: .shortened))
                                        .appText(.micro).foregroundStyle(.secondary)
                                }
                                if let m = rel.message, !m.isEmpty { Text(m).appText(.footnote).lineLimit(2) }
                                if let a = rel.author, !a.isEmpty { Text(a).appText(.caption).foregroundStyle(.secondary) }
                                if !rel.isCurrent {
                                    Button {
                                        pending = rel
                                    } label: {
                                        Label("Roll back to this", systemImage: "arrow.uturn.backward")
                                    }
                                    .buttonStyle(ActionButtonStyle(tint: .orange))
                                    Button(role: .destructive) { remove(rel) } label: { Label("Delete this release", systemImage: "trash") }
                                        .buttonStyle(ActionButtonStyle(tint: .red))
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Releases")
        .navigationBarTitleDisplayMode(.inline)
        .confirmAlert("Roll back \(title)?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), titleVisibility: .visible) {
            if let rel = pending { Button("Roll back to \(rel.shortSha)", role: .destructive) { rollback(rel) } }
        } message: {
            Text("The app switches to that release and restarts.")
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func snapshot() {
        Task {
            guard await model.authenticate(reason: "Save a snapshot of \(title)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/releases", body: ["source": "snapshot", "note": "Snapshot from the iOS app"]) }
                notice = "Snapshot saved."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove(_ rel: ReleaseItem) {
        Task {
            guard await model.authenticate(reason: "Delete release \(rel.shortSha)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)/releases/\(rel.id)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func rollback(_ rel: ReleaseItem) {
        Task {
            guard await model.authenticate(reason: "Roll back \(title)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/rollback", body: ["releaseId": rel.id]) }
                notice = "Rollback started. Follow it in the logs."
                error = nil
                try? await Task.sleep(for: .seconds(2))
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func load() async {
        do {
            let id = projectID
            releases = try await model.call { try await $0.get([ReleaseItem].self, "/api/projects/\(id)/releases") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

// MARK: - App settings: maintenance, limits, delete

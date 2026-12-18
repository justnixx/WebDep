import SwiftUI

/// The signed-in user's GitHub tokens ("git connections"), used to pull private repositories.
struct GitConnectionsView: View {
    @Environment(AppModel.self) private var model
    @State private var items: [GitCredential]?
    @State private var error: String?
    @State private var adding = false
    @State private var pendingDelete: GitCredential?

    var body: some View {
        Screen {
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No git connections", emptyIcon: "key.viewfinder", emptyMessage: "Add a GitHub token to deploy private repositories.", retry: { await load() }) { items in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(items) { c in
                        Card {
                            HStack(spacing: Spacing.m) {
                                IconTile(systemName: "key.viewfinder")
                                VStack(alignment: .leading, spacing: Spacing.xxs) {
                                    Text(c.label.isEmpty ? c.githubLogin : c.label).appText(.bodyMedium)
                                    Text("\(c.githubLogin) · \(c.tokenHint)").appText(.caption).foregroundStyle(.secondary)
                                    if !c.projects.isEmpty { Text("Used by \(c.projects.joined(separator: ", "))").appText(.caption).foregroundStyle(.secondary).lineLimit(2) }
                                }
                                Spacer()
                                Button(role: .destructive) { pendingDelete = c } label: { Image(systemName: "trash") }
                                    .foregroundStyle(Color.statusDanger)
                                    .accessibilityLabel("Remove connection")
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Git connections")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { adding = true } label: { Image(systemName: "plus") }.accessibilityLabel("Add connection")
            }
        }
        .sheet(isPresented: $adding) { AddGitConnectionSheet { await load() } }
        .confirmationDialog("Remove \(pendingDelete?.label ?? "this connection")?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let c = pendingDelete { Button("Remove", role: .destructive) { delete(c) } }
        } message: {
            Text("Apps that use it lose access to their private repository until another token is linked.")
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            items = try await model.call { try await $0.get([GitCredential].self, "/api/git-credentials") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func delete(_ c: GitCredential) {
        Task {
            guard await model.authenticate(reason: "Remove a git connection") else { return }
            do {
                let id = c.id
                try await model.call { try await $0.send("DELETE", "/api/git-credentials/\(id)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct AddGitConnectionSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onAdded: () async -> Void
    @State private var label = ""
    @State private var token = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "tag") { TextField("Label (optional)", text: $label) }
                FieldBox(icon: "key") {
                    SecureField("GitHub personal access token", text: $token).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Text("Create a fine-grained token on GitHub with read access to Contents. The token is sent once to the panel and is never kept in the app.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                if let error { ErrorBanner(text: error) }
                Button { add() } label: { Text(busy ? "Checking…" : "Add connection") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || token.isEmpty)
            }
            .navigationTitle("New connection")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func add() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Add a git connection") else { return }
            do {
                let (l, t) = (label, token)
                try await model.call { try await $0.send("POST", "/api/git-credentials", body: ["label": l, "token": t]) }
                token = ""
                await onAdded()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// Pick a repository from the user's GitHub connections.
struct GithubRepoPicker: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onPick: (GithubRepo) -> Void
    @State private var repos: [GithubRepo]?
    @State private var error: String?
    @State private var search = ""

    var body: some View {
        NavigationStack {
            Screen {
                AsyncContent(value: filtered, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No repositories", emptyIcon: "tray", retry: { await load() }) { list in
                    VStack(spacing: Spacing.s + 2) {
                        ForEach(list) { r in
                            Button { onPick(r); dismiss() } label: {
                                Card {
                                    HStack(spacing: Spacing.m) {
                                        IconTile(systemName: r.private ? "lock.fill" : "book.closed")
                                        VStack(alignment: .leading, spacing: Spacing.xxs) {
                                            Text(r.fullName).appText(.bodyMedium).lineLimit(1)
                                            Text(r.defaultBranch ?? "main").appText(.caption).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                    }
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .navigationTitle("GitHub")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $search)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .task { await load() }
        }
    }

    private var filtered: [GithubRepo]? {
        guard let repos else { return nil }
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        return q.isEmpty ? repos : repos.filter { $0.fullName.lowercased().contains(q) }
    }

    private func load() async {
        do {
            repos = try await model.call { try await $0.get([GithubRepo].self, "/api/github/repos") }
            error = nil
        } catch {
            self.error = describe(error)
        }
    }
}

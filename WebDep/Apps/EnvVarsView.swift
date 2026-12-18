import SwiftUI

struct EnvVarsView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var vars: [EnvVarItem]?
    @State private var error: String?
    @State private var editing: EditTarget?
    @State private var revealed: [String: String] = [:]
    @State private var pendingDelete: EnvVarItem?

    struct EditTarget: Identifiable {
        let id = UUID()
        var original: String?
        var key: String
        var value: String
        var isSecret: Bool
    }

    var body: some View {
        Screen {
            Button {
                editing = EditTarget(original: nil, key: "", value: "", isSecret: false)
            } label: {
                Label("Add variable", systemImage: "plus")
            }
            .buttonStyle(ActionButtonStyle())
            AsyncContent(value: vars, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No variables yet", emptyIcon: "key.horizontal", emptyMessage: "Add one to configure your app.", retry: { await load() }) { vars in
                VStack(spacing: 10) {
                    ForEach(vars) { item in
                        Card {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(item.key).appText(.monoStrong)
                                    if item.isSecret { Badge(text: "Secret", tint: .orange) }
                                    Spacer()
                                    Menu {
                                        Button {
                                            edit(item)
                                        } label: {
                                            Label("Edit", systemImage: "pencil")
                                        }
                                        Button(role: .destructive) {
                                            pendingDelete = item
                                        } label: {
                                            Label("Delete", systemImage: "trash")
                                        }
                                    } label: {
                                        Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).accessibilityLabel("More actions")
                                    }
                                }
                                HStack {
                                    Text(display(item)).appText(.monoFootnote)
                                        .foregroundStyle(.secondary).lineLimit(2)
                                    Spacer()
                                    if item.isSecret {
                                        Button {
                                            toggleReveal(item)
                                        } label: {
                                            Image(systemName: revealed[item.key] == nil ? "eye" : "eye.slash").accessibilityLabel(revealed[item.key] == nil ? "Reveal value" : "Hide value")
                                        }
                                        .foregroundStyle(Brand.blue)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Text("Changes take effect the next time the app restarts. Revealing a secret needs Face ID and is recorded in the audit log.")
                .appText(.footnote).foregroundStyle(.secondary)
        }
        .navigationTitle("Environment")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { target in
            EnvEditSheet(target: target) { await save($0) }
        }
        .confirmationDialog("Delete \(pendingDelete?.key ?? "")?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let item = pendingDelete { Button("Delete", role: .destructive) { delete(item) } }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func display(_ item: EnvVarItem) -> String {
        if item.isSecret { return revealed[item.key] ?? "••••••••" }
        return item.value
    }

    private func edit(_ item: EnvVarItem) {
        Task {
            var value = item.value
            if item.isSecret {
                guard await model.authenticate(reason: "Edit secret \(item.key)") else { return }
                value = await fetch(item.key) ?? ""
            }
            editing = EditTarget(original: item.key, key: item.key, value: value, isSecret: item.isSecret)
        }
    }

    private func fetch(_ key: String) async -> String? {
        let id = projectID
        return try? await model.call {
            try await $0.postDecoded(RevealedEnv.self, "/api/projects/\(id)/env/reveal", body: ["key": key])
        }.values[key]
    }

    private func toggleReveal(_ item: EnvVarItem) {
        if revealed[item.key] != nil {
            revealed[item.key] = nil
            return
        }
        Task {
            guard await model.authenticate(reason: "Reveal \(item.key)") else { return }
            if let value = await fetch(item.key) { revealed[item.key] = value }
        }
    }

    private func save(_ target: EditTarget) async -> String? {
        var body: [String: Any] = ["key": target.key, "value": target.value, "is_secret": target.isSecret]
        if let o = target.original, o != target.key { body["previous_key"] = o }
        do {
            let id = projectID
            try await model.call { try await $0.send("POST", "/api/projects/\(id)/env", body: body) }
            revealed[target.key] = nil
            await load()
            return nil
        } catch {
            return describe(error) ?? "Could not save."
        }
    }

    private func delete(_ item: EnvVarItem) {
        Task {
            guard await model.authenticate(reason: "Delete \(item.key)") else { return }
            do {
                let id = projectID
                let key = item.key.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? item.key
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)/env/\(key)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func load() async {
        do {
            let id = projectID
            vars = try await model.call { try await $0.get([EnvVarItem].self, "/api/projects/\(id)/env") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct EnvEditSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var target: EnvVarsView.EditTarget
    let save: (EnvVarsView.EditTarget) async -> String?
    @State private var error: String?
    @State private var busy = false

    init(target: EnvVarsView.EditTarget, save: @escaping (EnvVarsView.EditTarget) async -> String?) {
        _target = State(initialValue: target)
        self.save = save
    }

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "key") {
                    TextField("KEY", text: $target.key)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .appText(.mono)
                }
                FieldBox(icon: "text.cursor") {
                    TextField("value", text: $target.value, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .appText(.mono)
                }
                Card { Toggle("Secret (masked in the panel)", isOn: $target.isSecret).tint(Brand.blue) }
                if let error { ErrorBanner(text: error) }
                Button {
                    busy = true
                    Task {
                        error = await save(target)
                        busy = false
                        if error == nil { dismiss() }
                    }
                } label: {
                    Text("Save")
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || target.key.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .navigationTitle(target.original == nil ? "New variable" : "Edit variable")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

// MARK: - Releases and rollback

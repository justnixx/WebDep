import SwiftUI

// MARK: - Environment variables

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
            if let error { ErrorBanner(text: error) }
            Button {
                editing = EditTarget(original: nil, key: "", value: "", isSecret: false)
            } label: {
                Label("Add variable", systemImage: "plus")
            }
            .buttonStyle(ActionButtonStyle())
            if let vars, !vars.isEmpty {
                VStack(spacing: 10) {
                    ForEach(vars) { item in
                        Card {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(item.key).font(.system(.subheadline, design: .monospaced).weight(.semibold))
                                    if item.isSecret { Badge(text: "Secret", tint: .orange) }
                                    Spacer()
                                    Menu {
                                        Button { edit(item) } label: { Label("Edit", systemImage: "pencil") }
                                        Button(role: .destructive) { pendingDelete = item } label: { Label("Delete", systemImage: "trash") }
                                    } label: {
                                        Image(systemName: "ellipsis.circle").foregroundStyle(.secondary)
                                    }
                                }
                                HStack {
                                    Text(display(item)).font(.system(.footnote, design: .monospaced))
                                        .foregroundStyle(.secondary).lineLimit(2)
                                    Spacer()
                                    if item.isSecret {
                                        Button { toggleReveal(item) } label: {
                                            Image(systemName: revealed[item.key] == nil ? "eye" : "eye.slash")
                                        }
                                        .foregroundStyle(Brand.blue)
                                    }
                                }
                            }
                        }
                    }
                }
            } else if vars != nil {
                Card { Text("No variables yet.").foregroundStyle(.secondary) }
            }
            Text("Changes take effect the next time the app restarts. Revealing a secret needs Face ID and is recorded in the audit log.")
                .font(.footnote).foregroundStyle(.secondary)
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
        .overlay { if vars == nil && error == nil { ProgressView() } }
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
        if revealed[item.key] != nil { revealed[item.key] = nil; return }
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
                        .font(.system(.body, design: .monospaced))
                }
                FieldBox(icon: "text.cursor") {
                    TextField("value", text: $target.value, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.system(.body, design: .monospaced))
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
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if let releases, !releases.isEmpty {
                VStack(spacing: 10) {
                    ForEach(releases) { rel in
                        Card {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(rel.shortSha).font(.system(.subheadline, design: .monospaced).weight(.semibold))
                                    Badge(text: rel.status.capitalized, tint: rel.isCurrent ? .green : .gray)
                                    Spacer()
                                    Text(epochDate(rel.createdAt).formatted(date: .abbreviated, time: .shortened))
                                        .font(.caption2).foregroundStyle(.secondary)
                                }
                                if let m = rel.message, !m.isEmpty { Text(m).font(.footnote).lineLimit(2) }
                                if let a = rel.author, !a.isEmpty { Text(a).font(.caption).foregroundStyle(.secondary) }
                                if !rel.isCurrent {
                                    Button { pending = rel } label: {
                                        Label("Roll back to this", systemImage: "arrow.uturn.backward")
                                    }
                                    .buttonStyle(ActionButtonStyle(tint: .orange))
                                }
                            }
                        }
                    }
                }
            } else if releases != nil {
                Card { Text("No releases yet. Deploy the app first.").foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("Releases")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Roll back \(title)?", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }), titleVisibility: .visible) {
            if let rel = pending { Button("Roll back to \(rel.shortSha)", role: .destructive) { rollback(rel) } }
        } message: {
            Text("The app switches to that release and restarts.")
        }
        .refreshable { await load() }
        .overlay { if releases == nil && error == nil { ProgressView() } }
        .task { await load() }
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

struct AppSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectID: Int
    let name: String
    var onDeleted: () -> Void = {}

    @State private var settings: ProjectSettings?
    @State private var cpu = ""
    @State private var memory = ""
    @State private var disk = ""
    @State private var backups = ""
    @State private var error: String?
    @State private var notice: String?
    @State private var confirmDelete = false
    @State private var typedName = ""
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }

            SectionTitle("Maintenance")
            Card {
                Toggle(isOn: Binding(
                    get: { settings?.inMaintenance ?? false },
                    set: { setMaintenance($0) }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Maintenance page")
                        Text("Visitors see the maintenance page while it is on.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .tint(Brand.blue)
                .disabled(settings == nil || busy)
            }

            SectionTitle("Limits")
            Card {
                VStack(spacing: 12) {
                    limitField("CPU (% of one core)", $cpu)
                    limitField("Memory (MB)", $memory)
                    limitField("Disk (MB)", $disk)
                    limitField("Backups kept", $backups)
                    Text("0 means unlimited. Changing CPU or memory restarts a running app. Needs an admin account.")
                        .font(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Button { saveLimits() } label: { Text("Save limits") }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || settings == nil)

            SectionTitle("Danger zone")
            Button(role: .destructive) { confirmDelete = true } label: {
                Label("Delete app", systemImage: "trash")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Delete \(name)?", isPresented: $confirmDelete) {
            TextField("Type the app name", text: $typedName).textInputAutocapitalization(.never)
            Button("Delete", role: .destructive) { delete() }
            Button("Cancel", role: .cancel) { typedName = "" }
        } message: {
            Text("This permanently removes the app, its files, container data and cache. It cannot be undone. Type \"\(name)\" to confirm.")
        }
        .task { await load() }
    }

    private func limitField(_ title: String, _ binding: Binding<String>) -> some View {
        HStack {
            Text(title).font(.subheadline)
            Spacer()
            TextField("0", text: binding)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
                .frame(width: 100)
                .font(.system(.body, design: .monospaced))
        }
    }

    private func load() async {
        do {
            let id = projectID
            let s = try await model.call { try await $0.get(ProjectSettings.self, "/api/projects/\(id)") }
            settings = s
            cpu = String(s.cpuLimit ?? 0)
            memory = String(s.memoryLimitMb ?? 0)
            disk = String(s.diskLimitMb ?? 0)
            backups = String(s.backupLimit ?? 0)
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func setMaintenance(_ on: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/maintenance", body: ["enabled": on]) }
                notice = on ? "Maintenance page on." : "Maintenance page off."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func saveLimits() {
        guard let c = Int(cpu), let m = Int(memory), let d = Int(disk), let b = Int(backups), c >= 0, m >= 0, d >= 0, b >= 0 else {
            error = "Limits must be whole numbers, 0 or more."
            return
        }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change limits of \(name)") else { return }
            do {
                let id = projectID
                try await model.call {
                    try await $0.send("PUT", "/api/projects/\(id)/limits",
                                      body: ["cpu": c, "memoryMb": m, "diskMb": d, "backups": b])
                }
                notice = "Limits saved."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func delete() {
        guard typedName.trimmingCharacters(in: .whitespaces) == name else {
            error = "The name did not match, so nothing was deleted."
            typedName = ""
            return
        }
        typedName = ""
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Delete \(name)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)") }
                onDeleted()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

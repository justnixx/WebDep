import SwiftUI

/// Server packages (databases, runtimes, tools) per node, with install, update and uninstall.
struct ModulesView: View {
    @Environment(AppModel.self) private var model
    @State private var reply: ModulesReply?
    @State private var error: String?
    @State private var showCustom = false

    var body: some View {
        Screen {
            AsyncContent(value: reply, error: error, isEmpty: { $0.nodes.isEmpty }, emptyTitle: "No nodes", emptyIcon: "square.stack.3d.up", retry: { await load() }) { r in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(r.nodes) { node in
                        NavigationLink { NodeModulesView(node: node, catalog: r.catalog, onChange: { await load() }) } label: {
                            Card {
                                HStack(spacing: Spacing.m) {
                                    IconTile(systemName: "square.stack.3d.up", tint: node.requiredMissingCount > 0 ? .orange : Brand.blue)
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(node.name).appText(.bodyMedium)
                                        Text("\(node.installedCount) of \(node.totalCount) installed · \(node.packageManager)").appText(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if node.requiredMissingCount > 0 { Badge(text: "\(node.requiredMissingCount) required missing", tint: Color.statusWarning) }
                                    Image(systemName: "chevron.right").appText(.footnoteStrong).foregroundStyle(.tertiary).accessibilityHidden(true)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                    NavigationLink { CustomModulesView(onChange: { await load() }) } label: { LinkRow(icon: "wrench.and.screwdriver", title: "Custom modules", subtitle: "\(r.customModules.count) defined") }
                        .buttonStyle(.plain)
                }
            }
        }
        .navigationTitle("Modules")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            reply = try await model.call { try await $0.get(ModulesReply.self, "/api/cluster/modules") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct NodeModulesView: View {
    @Environment(AppModel.self) private var model
    let node: ModulesReply.NodeView
    let catalog: [ModulesReply.Entry]
    let onChange: () async -> Void
    @State private var statuses: [ModulesReply.Status] = []
    @State private var error: String?
    @State private var notice: String?
    @State private var busyID: String?
    @State private var pendingUninstall: ModulesReply.Entry?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if node.status != "online" {
                Text("This node is offline, so packages cannot be changed.").appText(.footnote).foregroundStyle(.secondary)
            }
            let grouped = Dictionary(grouping: catalog, by: \.category)
            ForEach(grouped.keys.sorted(), id: \.self) { category in
                SectionTitle(category.capitalized)
                ForEach(grouped[category] ?? []) { entry in row(entry) }
            }
        }
        .navigationTitle(node.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Uninstall \(pendingUninstall?.name ?? "")?", isPresented: Binding(get: { pendingUninstall != nil }, set: { if !$0 { pendingUninstall = nil } }), titleVisibility: .visible) {
            if let e = pendingUninstall { Button("Uninstall", role: .destructive) { run("uninstall", e) } }
        } message: {
            Text("Apps that depend on it may stop working.")
        }
        .onAppear { statuses = node.modules }
    }

    private func status(_ id: String) -> ModulesReply.Status? { statuses.first { $0.id == id } }

    private func row(_ entry: ModulesReply.Entry) -> some View {
        let st = status(entry.id)
        let installed = st?.installed ?? false
        let update = (st?.updateAvailable ?? "").isEmpty ? nil : st?.updateAvailable
        return Card {
            HStack(spacing: Spacing.m) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    HStack(spacing: Spacing.xs) {
                        Text(entry.name).appText(.bodyMedium)
                        if entry.required { Badge(text: "Required", tint: Color.statusWarning) }
                    }
                    Text(entry.description).appText(.caption).foregroundStyle(.secondary).lineLimit(2)
                    if installed, let v = st?.version, !v.isEmpty { Text(v).appText(.caption).foregroundStyle(.tertiary) }
                    if let update { Text("Update available: \(update)").appText(.caption).foregroundStyle(Color.statusWarning) }
                }
                Spacer()
                if busyID == entry.id {
                    ProgressView()
                } else {
                    Menu {
                        if !installed { Button { run("install", entry) } label: { Label("Install", systemImage: "arrow.down.circle") } }
                        if installed && update != nil && !entry.id.hasPrefix("custom") { Button { run("update", entry) } label: { Label("Update", systemImage: "arrow.triangle.2.circlepath") } }
                        if installed && !entry.required { Button(role: .destructive) { pendingUninstall = entry } label: { Label("Uninstall", systemImage: "trash") } }
                    } label: {
                        Image(systemName: installed ? "checkmark.circle.fill" : "plus.circle")
                            .foregroundStyle(installed ? Color.statusSuccess : Brand.blue)
                            .accessibilityLabel(installed ? "\(entry.name) installed, actions" : "Install \(entry.name)")
                    }
                    .disabled(node.status != "online")
                }
            }
        }
    }

    private func run(_ action: String, _ entry: ModulesReply.Entry) {
        busyID = entry.id
        notice = nil
        Task {
            defer { busyID = nil }
            guard await model.authenticate(reason: "\(action.capitalized) \(entry.name) on \(node.name)") else { return }
            do {
                let id = node.nodeId
                _ = try await model.call { try await $0.send("POST", "/api/cluster/nodes/\(id)/modules/\(action)", body: ["moduleIds": [entry.id]], timeout: 600) }
                let fresh = try await model.call { try await $0.get(ModulesReply.self, "/api/cluster/modules") }
                statuses = fresh.nodes.first { $0.nodeId == id }?.modules ?? statuses
                notice = "\(entry.name): \(action) finished."
                error = nil
                await onChange()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// Add your own package to the catalog: a command to look for and the package names per package manager.
struct CustomModulesView: View {
    @Environment(AppModel.self) private var model
    let onChange: () async -> Void
    @State private var items: [CustomModule]?
    @State private var error: String?
    @State private var editing: CustomModule?
    @State private var adding = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            Button { adding = true } label: { Label("Add custom module", systemImage: "plus") }
                .buttonStyle(ActionButtonStyle())
            AsyncContent(value: items, error: nil, isEmpty: { $0.isEmpty }, emptyTitle: "No custom modules", emptyIcon: "wrench.and.screwdriver", emptyMessage: "Add a package the built-in catalog does not cover.", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list) { m in
                        Button { editing = m } label: {
                            Card {
                                HStack {
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(m.name).appText(.bodyMedium)
                                        Text("Checks \(m.command)").appText(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Image(systemName: "chevron.right").appText(.footnoteStrong).foregroundStyle(.tertiary).accessibilityHidden(true)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Custom modules")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $adding) { NavigationStack { CustomModuleForm(existing: nil) { await reload() } } }
        .sheet(item: $editing) { m in NavigationStack { CustomModuleForm(existing: m) { await reload() } } }
        .refreshable { await load() }
        .task { await load() }
    }

    private func reload() async {
        await load()
        await onChange()
    }

    private func load() async {
        do {
            items = try await model.call { try await $0.get([CustomModule].self, "/api/cluster/custom-modules") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct CustomModuleForm: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let existing: CustomModule?
    let onDone: () async -> Void
    @State private var name = ""
    @State private var detail = ""
    @State private var command = ""
    @State private var versionArg = "--version"
    @State private var packages: [String: String] = [:]
    @State private var error: String?
    @State private var busy = false
    @State private var confirmDelete = false

    private static let managers = ["apt", "dnf", "apk", "pacman", "winget"]

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            FieldBox(icon: "textformat") { TextField("Name", text: $name) }
            FieldBox(icon: "text.alignleft") { TextField("Description (optional)", text: $detail) }
            FieldBox(icon: "terminal") { TextField("Check command, like ffmpeg", text: $command).textInputAutocapitalization(.never).autocorrectionDisabled() }
            FieldBox(icon: "number") { TextField("Version flag", text: $versionArg).textInputAutocapitalization(.never).autocorrectionDisabled() }
            SectionTitle("Packages")
            Text("Package names per package manager, separated by spaces. Fill in the ones your nodes use.").appText(.footnote).foregroundStyle(.secondary)
            ForEach(Self.managers, id: \.self) { pm in
                FieldBox(icon: "shippingbox") {
                    TextField(pm, text: Binding(get: { packages[pm] ?? "" }, set: { packages[pm] = $0 }))
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
            Button { save() } label: { Text("Save") }
                .buttonStyle(BrandButtonStyle()).disabled(busy || name.isEmpty || command.isEmpty)
            if existing != nil {
                Button(role: .destructive) { confirmDelete = true } label: { Label("Delete", systemImage: "trash") }
                    .buttonStyle(ActionButtonStyle(tint: .red)).disabled(busy)
            }
        }
        .navigationTitle(existing == nil ? "New module" : "Edit module")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .confirmationDialog("Delete this module?", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { remove() }
        } message: {
            Text("It leaves the catalog. Packages already installed stay installed.")
        }
        .onAppear {
            guard let m = existing, name.isEmpty else { return }
            name = m.name
            detail = m.description
            command = m.command
            versionArg = m.versionArgs.joined(separator: " ")
            packages = m.packages.mapValues { $0.joined(separator: " ") }
        }
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Save a custom module") else { return }
            var pk: [String: [String]] = [:]
            for (k, v) in packages {
                let list = v.split(whereSeparator: { $0 == " " || $0 == "," }).map(String.init)
                if !list.isEmpty { pk[k] = list }
            }
            let body: [String: Any] = [
                "id": existing?.id ?? "",
                "name": name,
                "description": detail,
                "command": command,
                "versionArgs": versionArg.split(separator: " ").map(String.init),
                "packages": pk,
            ]
            do {
                try await model.call { try await $0.send("POST", "/api/cluster/custom-modules", body: body) }
                await onDone()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove() {
        guard let m = existing else { return }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Delete \(m.name)") else { return }
            do {
                try await model.call { try await $0.send("DELETE", "/api/cluster/custom-modules/\(m.id)") }
                await onDone()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

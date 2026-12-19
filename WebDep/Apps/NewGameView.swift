import SwiftUI

/// New Game Server: pick a game from the catalog, fill its settings, create.
struct NewGameView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    @State private var category = "All"
    @State private var search = ""
    @State private var selected: Game?
    @State private var values: [String: String] = [:]
    @State private var name = ""
    @State private var port = ""
    @State private var nodeID = 0
    @State private var access = "public"
    @State private var ips = ""
    @State private var cpu = "0"
    @State private var memory = "0"
    @State private var disk = "0"
    @State private var backups = "0"
    @State private var error: String?
    @State private var busy = false

    private var games: [Game] {
        GameCatalog.all.filter { g in
            (category == "All" || g.category == category)
                && (search.isEmpty || "\(g.name) \(g.blurb) \(g.category)".lowercased().contains(search.lowercased()))
        }
    }

    private var missingRequired: Bool {
        guard let g = selected else { return true }
        return g.vars.contains { $0.required && (values[$0.key] ?? ($0.kind == .check ? "" : $0.default)).trimmingCharacters(in: .whitespaces).isEmpty }
    }

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                FieldBox(icon: "magnifyingglass") { TextField("Search games", text: $search).textInputAutocapitalization(.never).autocorrectionDisabled() }
                ChipBar(options: GameCatalog.categories.map { ($0, $0) }, selection: $category)
                VStack(spacing: Spacing.s) {
                    ForEach(games) { g in
                        Button { pick(g) } label: {
                            BentoTile {
                                HStack(spacing: Spacing.m) {
                                    IconTile(systemName: g.icon, tint: selected?.id == g.id ? Brand.blue : .gray)
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(g.name).appText(.bodyMedium)
                                        Text(g.blurb).appText(.caption).foregroundStyle(.secondary).lineLimit(2)
                                        Text("\(g.proto) \(g.port) · \(g.ramText)").appText(.micro).foregroundStyle(.tertiary)
                                    }
                                    Spacer(minLength: 0)
                                    if selected?.id == g.id { Image(systemName: "checkmark.circle.fill").foregroundStyle(Brand.blue).accessibilityLabel("Selected") }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                    if games.isEmpty { Text("No game matches that search.").appText(.footnote).foregroundStyle(.secondary) }
                }
                if let g = selected { settings(g) }
            }
            .navigationTitle("New game server")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    @ViewBuilder private func settings(_ g: Game) -> some View {
        SectionTitle(g.name)
        if let note = g.note { Text(note).appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
        FieldBox(icon: "textformat") { TextField("Server name in the panel", text: $name) }
        ForEach(g.vars) { v in varField(v) }
        PortField(port: $port, base: g.port, nodeID: nodeID)
        NodePickerRow(nodeID: $nodeID)
        AccessPolicyRows(mode: $access, ips: $ips)
        DisclosureGroup("Install and start commands") {
            let built = g.build(values)
            VStack(alignment: .leading, spacing: Spacing.s) {
                Text("Install").appText(.caption).foregroundStyle(.secondary)
                Text(built.install).appText(.monoSmall).textSelection(.enabled)
                Text("Start").appText(.caption).foregroundStyle(.secondary)
                Text(built.start).appText(.monoSmall).textSelection(.enabled)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(.top, Spacing.s)
        }
        .appText(.subheadStrong)
        .padding(Spacing.m + Spacing.xxs)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
        LimitsSection(cpu: $cpu, memory: $memory, disk: $disk, backups: $backups)
        Button { create(g) } label: { Text(busy ? "Creating…" : "Create game server") }
            .buttonStyle(BrandButtonStyle()).disabled(busy || missingRequired || name.trimmingCharacters(in: .whitespaces).isEmpty)
            .accessibilityIdentifier("app.save")
    }

    @ViewBuilder private func varField(_ v: GameVar) -> some View {
        let binding = Binding<String>(get: { values[v.key] ?? v.default }, set: { values[v.key] = $0 })
        switch v.kind {
        case .check:
            ToggleRow(title: LocalizedStringKey(v.label), isOn: Binding(get: { values[v.key] == "1" }, set: { values[v.key] = $0 ? "1" : "" }))
        case .password:
            BentoTile(title: LocalizedStringKey(v.label + (v.required ? " *" : "")), icon: "lock") {
                SecureField(v.hint ?? "", text: binding).textInputAutocapitalization(.never)
            }
        default:
            BentoTile(title: LocalizedStringKey(v.label + (v.required ? " *" : "")), icon: "slider.horizontal.3") {
                TextField(v.hint ?? "", text: binding).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .keyboardType(v.kind == .number ? .numberPad : .default)
            }
        }
    }

    private func pick(_ g: Game) {
        selected = g
        values = [:]
        name = g.name
        access = "public"
    }

    private func create(_ g: Game) {
        busy = true
        error = nil
        let slug = slugify(name)
        let built = g.build(values)
        var body: [String: Any] = [
            "name": name.trimmingCharacters(in: .whitespaces), "slug": slug, "repo_url": "local", "branch": "local",
            "project_kind": "service", "project_type": "game:\(g.id)", "deploy_method": "managed", "deploy_dir": "./data/services/\(slug)",
            "install_cmd": built.install, "build_cmd": "", "start_cmd": built.start, "health_url": "", "port": Int(port) ?? 0,
            "domains": [String](), "access_mode": access, "allowed_ips": ips.trimmingCharacters(in: .whitespacesAndNewlines), "auto_deploy": false,
            "git_credential_id": NSNull(),
        ]
        if nodeID > 0 { body["node_id"] = nodeID }
        body.merge(limitBody(cpu: cpu, memory: memory, disk: disk, backups: backups)) { $1 }
        let payload = body
        Task {
            defer { busy = false }
            do {
                if try await createProject(model, payload, reason: "Create a game server") { await onCreated(); dismiss() }
            } catch {
                self.error = describe(error)
            }
        }
    }
}

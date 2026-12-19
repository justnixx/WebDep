import SwiftUI

/// Platform Settings, grouped like the website: switches for on/off, menus for a fixed choice,
/// steppers for numbers. Secrets are never sent to the app by the panel. Only changed keys are saved.
struct PanelSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var settings: [String: String]?
    @State private var draft: [String: String] = [:]
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var editing: Row?

    struct Row: Identifiable {
        let key: String
        var value: String
        var id: String { key }
    }

    private static let known: Set<String> = [
        "allow_registration", "registration_email_domains", "require_2fa", "min_free_mb", "default_retention",
        "step_timeout_s", "deploy_timeout_s", "audit_retention_days", "db_backup_keep", "notify_webhook_url",
        "panel_theme", "update_channel", "update_repo",
    ]

    private func value(_ key: String, _ fallback: String) -> String { draft[key] ?? settings?[key] ?? fallback }
    private func binding(_ key: String, _ fallback: String) -> Binding<String> {
        Binding(get: { value(key, fallback) }, set: { draft[key] = $0 })
    }
    private func intBinding(_ key: String, _ fallback: Int) -> Binding<Int> {
        Binding(get: { Int(value(key, String(fallback))) ?? fallback }, set: { draft[key] = String($0) })
    }
    private func boolBinding(_ key: String, _ fallback: Bool) -> Binding<Bool> {
        Binding(get: { value(key, fallback ? "true" : "false") != "false" }, set: { draft[key] = $0 ? "true" : "false" })
    }

    private var changed: [String: String] {
        draft.filter { $0.value != (settings?[$0.key] ?? $0.value) || settings?[$0.key] == nil }
    }

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            if let error { ErrorBanner(text: error) }
            if let settings {
                SectionTitle("Accounts")
                ToggleRow(title: "Allow account requests", subtitle: "Anyone can ask for an account from the sign-in page. An admin approves each one.", isOn: boolBinding("allow_registration", true))
                BentoTile(title: "Allowed email domains", icon: "envelope") {
                    TextField("Comma separated, empty allows any", text: binding("registration_email_domains", "")).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                OptionRow(title: "Require two-factor", subtitle: "Needs your own two-factor first.", options: [("Off", "off"), ("For admins", "admins"), ("For everyone", "everyone")], selection: binding("require_2fa", "off"))

                SectionTitle("Deploy defaults")
                StepperRow(title: "Minimum free disk", value: intBinding("min_free_mb", 500), range: 100...100_000, step: 100) { "\($0) MB" }
                StepperRow(title: "Releases to keep", value: intBinding("default_retention", 10), range: 2...50) { "\($0) releases" }
                OptionRow(title: "Step timeout", options: durations([300, 900, 1800, 3600], current: value("step_timeout_s", "900")), selection: binding("step_timeout_s", "900"))
                OptionRow(title: "Deploy timeout", options: durations([900, 1800, 3600, 7200], current: value("deploy_timeout_s", "1800")), selection: binding("deploy_timeout_s", "1800"))

                SectionTitle("Maintenance")
                OptionRow(title: "Keep activity log for", options: choices([("Forever", "0"), ("30 days", "30"), ("90 days", "90"), ("6 months", "180"), ("1 year", "365"), ("2 years", "730")], current: value("audit_retention_days", "365"), unit: "days"), selection: binding("audit_retention_days", "365"))
                OptionRow(title: "Daily panel backups", subtitle: "How many to keep.", options: choices([("Off", "0"), ("3", "3"), ("7", "7"), ("14", "14"), ("30", "30")], current: value("db_backup_keep", "7"), unit: ""), selection: binding("db_backup_keep", "7"))
                BentoTile(title: "Notification webhook", icon: "bell") {
                    TextField("https://…, empty turns it off", text: binding("notify_webhook_url", "")).textInputAutocapitalization(.never).keyboardType(.URL).autocorrectionDisabled()
                }

                SectionTitle("Platform theme")
                ThemePicker(selection: binding("panel_theme", "midnight-ink"))

                SectionTitle("Platform update")
                OptionRow(title: "Release channel", options: [("Stable (releases from main)", "stable"), ("Beta (pre-releases from develop)", "beta")], selection: binding("update_channel", "stable"))
                BentoTile(title: "Update source", icon: "link") {
                    TextField("owner/repository", text: binding("update_repo", "")).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Text("The GitHub repository the panel checks for updates.").appText(.caption).foregroundStyle(.secondary)
                }

                Button { save() } label: { Text(busy ? "Saving…" : "Save changes") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || changed.isEmpty)

                let others = settings.keys.filter { !Self.known.contains($0) }.sorted()
                if !others.isEmpty {
                    DisclosureGroup("Other settings") {
                        VStack(spacing: Spacing.s + 2) {
                            ForEach(others, id: \.self) { key in otherRow(key, settings[key] ?? "") }
                        }
                        .padding(.top, Spacing.s)
                    }
                    .appText(.subheadStrong)
                    .padding(Spacing.m + Spacing.xxs)
                    .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
                }
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { row in
            SettingEditSheet(row: row) { value in await saveOne(row.key, value) }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func durations(_ seconds: [Int], current: String) -> [(label: String, value: String)] {
        var list = seconds.map { (label: $0 >= 3600 ? "\($0 / 3600) h" : "\($0 / 60) min", value: String($0)) }
        if !list.contains(where: { $0.value == current }), let n = Int(current) { list.append((label: "\(n) s", value: current)) }
        return list
    }

    private func choices(_ base: [(String, String)], current: String, unit: String) -> [(label: String, value: String)] {
        var list = base.map { (label: $0.0, value: $0.1) }
        if !list.contains(where: { $0.value == current }) { list.append((label: "\(current) \(unit)", value: current)) }
        return list
    }

    private func otherRow(_ key: String, _ value: String) -> some View {
        let locked = value.contains("•") || key.hasSuffix("_configured") || key.hasSuffix("_masked") || key.hasSuffix("_count")
        return Button { if !locked { editing = Row(key: key, value: value) } } label: {
            HStack {
                Text(humanize(key)).appText(.subheadMedium)
                Spacer()
                if locked { Image(systemName: "lock.fill").appText(.caption).foregroundStyle(.secondary).accessibilityLabel("Read only") }
                else { Text(value.isEmpty ? "–" : value).appText(.monoSmall).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .buttonStyle(.plain)
    }

    private func load() async {
        do {
            settings = try await model.call { try await $0.get([String: String].self, "/api/settings") }
            draft = [:]
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func save() {
        var body = changed
        let channel = body.removeValue(forKey: "update_channel")
        let repo = body.removeValue(forKey: "update_repo")
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change platform settings") else { return }
            do {
                if !body.isEmpty { try await model.call { try await $0.send("PUT", "/api/settings", body: body) } }
                if let channel { try await model.call { try await $0.send("PUT", "/api/system/update/channel", body: ["channel": channel]) } }
                if let repo { try await model.call { try await $0.send("POST", "/api/system/update/repo", body: ["repo": repo]) } }
                notice = "Settings saved."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func saveOne(_ key: String, _ value: String) async -> String? {
        guard await model.authenticate(reason: "Change a panel setting") else { return "Not confirmed." }
        do {
            try await model.call { try await $0.send("PUT", "/api/settings", body: [key: value]) }
            notice = "\(humanize(key)) saved."
            await load()
            return nil
        } catch {
            return describe(error)
        }
    }
}

struct SettingEditSheet: View {
    @Environment(\.dismiss) private var dismiss
    let row: PanelSettingsView.Row
    let save: (String) async -> String?
    @State private var value: String
    @State private var error: String?
    @State private var busy = false

    init(row: PanelSettingsView.Row, save: @escaping (String) async -> String?) {
        self.row = row
        self.save = save
        _value = State(initialValue: row.value)
    }

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "slider.horizontal.3") {
                    TextField("Value", text: $value, axis: .vertical).textInputAutocapitalization(.never).autocorrectionDisabled().appText(.mono)
                }
                Text("Changing some settings, such as the two-factor rule, can affect every sign-in. The panel checks each value.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                if let error { ErrorBanner(text: error) }
                Button {
                    busy = true
                    Task { error = await save(value); busy = false; if error == nil { dismiss() } }
                } label: { Text("Save") }
                .buttonStyle(BrandButtonStyle()).disabled(busy)
            }
            .navigationTitle(humanize(row.key))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

struct PanelBackupFile: Decodable, Identifiable {
    let name: String
    let size: Double
    let createdAt: Double
    let kind: String
    var id: String { name }
}

struct PanelBackupsView: View {
    @Environment(AppModel.self) private var model
    @State private var items: [PanelBackupFile]?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var shareURL: URL?

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            Button { create() } label: { Label("Back up the panel now", systemImage: "externaldrive.badge.plus") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No panel backups", emptyIcon: "externaldrive", emptyMessage: "Back up now to create one.", retry: { await load() }) { items in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(items) { b in
                        BentoTile {
                            HStack(spacing: Spacing.m) {
                                IconTile(systemName: "externaldrive.fill", tint: Brand.blue)
                                VStack(alignment: .leading, spacing: Spacing.xxs) {
                                    Text(epochDate(Int(b.createdAt)).formatted(date: .abbreviated, time: .shortened)).appText(.bodyMedium)
                                    Text(formatBytes(b.size)).appText(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: Spacing.s)
                                Badge(text: kindText(b.kind), tint: b.kind == "manual" ? Brand.blue : .secondary)
                                Button { download(b) } label: { Image(systemName: "arrow.down.circle") }
                                    .accessibilityLabel("Download backup")
                            }
                        }
                    }
                }
            }
            Text("Restoring a panel backup is done from the panel in a browser.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle("Panel backups")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $shareURL) { ShareSheet(url: $0) }
        .refreshable { await load() }
        .task { await load() }
    }

    private func kindText(_ k: String) -> String {
        switch k {
        case "daily": "Daily"
        case "manual": "Manual"
        case "pre-upgrade": "Before update"
        default: k.capitalized
        }
    }

    private func load() async {
        do {
            struct Reply: Decodable { let backups: [PanelBackupFile] }
            items = try await model.call { try await $0.get(Reply.self, "/api/system/backups") }.backups.sorted { $0.createdAt > $1.createdAt }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    /// A panel backup holds the whole control database, so it needs Face ID.
    private func download(_ b: PanelBackupFile) {
        Task {
            guard await model.authenticate(reason: "Download a panel backup") else { return }
            do {
                shareURL = try await model.call { try await $0.download("/api/system/backups/\(b.name)", fallbackName: b.name) }
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func create() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Back up the panel") else { return }
            do {
                try await model.call { try await $0.send("POST", "/api/system/backups") }
                notice = "Backup created."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// The platform themes from the website, in a menu with a colour preview.
struct ThemePicker: View {
    @Binding var selection: String

    struct Theme { let id: String, name: String, category: String, colors: [String] }
    static let themes: [Theme] = [
        .init(id: "midnight-ink", name: "Midnight Ink", category: "Dark • Cobalt", colors: ["0b101d", "111829", "4f8ef7", "eef1f7"]),
        .init(id: "obsidian-carbon", name: "Obsidian Carbon", category: "OLED • Cyan", colors: ["090a0d", "111318", "38bdf8", "f1f5f9"]),
        .init(id: "nordic-frost", name: "Nordic Frost", category: "Dark • Glacier", colors: ["1a1f29", "222836", "88c0d0", "eceff4"]),
        .init(id: "emerald-terminal", name: "Emerald Terminal", category: "Dark • Mint", colors: ["08110e", "0e1c17", "34d399", "ecfdf5"]),
        .init(id: "catppuccin-mocha", name: "Catppuccin Mocha", category: "Dark • Mocha", colors: ["181825", "1e1e2e", "89b4fa", "cdd6f4"]),
        .init(id: "tokyo-dusk", name: "Tokyo Dusk", category: "Dark • Indigo", colors: ["131521", "1a1d2d", "7aa2f7", "c0caf5"]),
        .init(id: "gruvbox-warm", name: "Gruvbox Warm", category: "Dark • Amber", colors: ["1b1917", "24211e", "e09f3e", "ebdbb2"]),
        .init(id: "crimson-ember", name: "Crimson Ember", category: "Dark • Rose", colors: ["120c0e", "1b1215", "fb7185", "f8eff1"]),
        .init(id: "daylight-crisp", name: "Daylight Crisp", category: "Light • Sapphire", colors: ["f3f6fb", "ffffff", "2563eb", "0f172a"]),
        .init(id: "paper-espresso", name: "Paper Pine", category: "Light • Forest", colors: ["f4f1ea", "fcfbf7", "15803d", "1c1917"]),
        .init(id: "sage-mist", name: "Sage Mist", category: "Dark • Soft Sage", colors: ["1b201d", "222925", "8fb39b", "d6ddd7"]),
        .init(id: "lavender-dusk", name: "Lavender Dusk", category: "Dark • Soft Violet", colors: ["1c1b22", "24232c", "a99bd6", "dcd9e6"]),
        .init(id: "harbor-slate", name: "Harbor Slate", category: "Dark • Soft Teal", colors: ["192127", "202a31", "7fb4bf", "d3dee3"]),
        .init(id: "cocoa-ember", name: "Cocoa Ember", category: "Dark • Soft Amber", colors: ["1f1b18", "28231f", "d1a774", "e3dbd2"]),
        .init(id: "soft-linen", name: "Soft Linen", category: "Light • Dimmed", colors: ["e7e2d8", "efebe3", "4f7f7a", "38342f"]),
    ]

    private var current: Theme { Self.themes.first { $0.id == selection } ?? Self.themes[0] }

    var body: some View {
        BentoTile {
            HStack(spacing: Spacing.m) {
                swatch(current)
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(current.name).appText(.bodyMedium)
                    Text(current.category).appText(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: Spacing.s)
                Picker("Theme", selection: $selection) {
                    ForEach(Self.themes, id: \.id) { Text($0.name).tag($0.id) }
                }
                .labelsHidden().tint(Brand.blue)
            }
        }
    }

    private func swatch(_ t: Theme) -> some View {
        HStack(spacing: 0) {
            ForEach(t.colors, id: \.self) { Rectangle().fill(Color(hex: $0)) }
        }
        .frame(width: 64, height: 36)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.primary.opacity(0.15), lineWidth: 0.5))
        .accessibilityHidden(true)
    }
}

extension Color {
    init(hex: String) {
        let v = UInt32(hex, radix: 16) ?? 0
        self.init(red: Double((v >> 16) & 255) / 255, green: Double((v >> 8) & 255) / 255, blue: Double(v & 255) / 255)
    }
}

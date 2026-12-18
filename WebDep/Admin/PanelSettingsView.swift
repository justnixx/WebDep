import SwiftUI

/// Panel settings stored as key and value. Secrets are never sent to the app by the panel, so a
/// value that looks masked is shown but cannot be edited here. Only the key you change is saved.
struct PanelSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var settings: [String: String]?
    @State private var error: String?
    @State private var notice: String?
    @State private var editing: Row?

    struct Row: Identifiable {
        let key: String
        var value: String
        var id: String { key }
    }

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            AsyncContent(value: settings, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No settings", retry: { await load() }) { settings in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(settings.keys.sorted(), id: \.self) { key in
                        let value = settings[key] ?? ""
                        let locked = value.contains("•") || key.hasSuffix("_configured") || key.hasSuffix("_masked") || key.hasSuffix("_count")
                        Button { if !locked { editing = Row(key: key, value: value) } } label: {
                            Card {
                                VStack(alignment: .leading, spacing: Spacing.xs) {
                                    HStack {
                                        Text(humanize(key)).appText(.subheadMedium)
                                        Spacer()
                                        if locked { Image(systemName: "lock.fill").appText(.caption).foregroundStyle(.secondary).accessibilityLabel("Read only") }
                                    }
                                    Text(value.isEmpty ? "–" : value).appText(.monoSmall).foregroundStyle(.secondary).lineLimit(3)
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $editing) { row in
            SettingEditSheet(row: row) { value in await save(row.key, value) }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            settings = try await model.call { try await $0.get([String: String].self, "/api/settings") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func save(_ key: String, _ value: String) async -> String? {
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

struct PanelBackupsView: View {
    @Environment(AppModel.self) private var model
    @State private var items: [JSONValue]?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            Button { create() } label: { Label("Back up the panel now", systemImage: "externaldrive.badge.plus") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No panel backups", emptyIcon: "externaldrive", retry: { await load() }) { items in
                JSONTreeView(value: .array(items))
            }
            Text("Restoring or downloading a panel backup is done from the panel in a browser.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle("Panel backups")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            struct Reply: Decodable { let backups: [JSONValue] }
            items = try await model.call { try await $0.get(Reply.self, "/api/system/backups") }.backups
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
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

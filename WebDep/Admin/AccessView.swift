import SwiftUI

/// Who can do what on one app or database. `scope` is "project" or "database".
struct AppAccessView: View {
    @Environment(AppModel.self) private var model
    let scope: String
    let id: Int
    @State private var view: AccessView?
    @State private var error: String?
    @State private var notice: String?
    @State private var search = ""
    @State private var editing: EditTarget?

    struct EditTarget: Identifiable {
        let id: Int
        let title: String
        var powers: Set<String>
        let isNew: Bool
    }

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            AsyncContent(value: view, error: error, retry: { await load() }) { v in
                VStack(spacing: Spacing.l) {
                    if v.users.isEmpty {
                        EmptyStateView(title: "Only admins have access", icon: "person.2", message: "Search below to add someone.")
                    }
                    VStack(spacing: Spacing.s + 2) {
                        ForEach(v.users) { u in
                            Card {
                                HStack(spacing: Spacing.m) {
                                    IconTile(systemName: "person.fill")
                                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                                        Text(u.title).appText(.bodyMedium)
                                        Text(u.viaAll ? "Every app (set in the user editor)" : (u.powers.isEmpty ? "Access only" : u.powers.joined(separator: ", ")))
                                            .appText(.caption).foregroundStyle(.secondary).lineLimit(2)
                                    }
                                    Spacer()
                                    if u.editable && !u.viaAll {
                                        Menu {
                                            Button { editing = EditTarget(id: u.id, title: u.title, powers: Set(u.powers), isNew: false) } label: { Label("Change permissions", systemImage: "slider.horizontal.3") }
                                            Button(role: .destructive) { remove(u) } label: { Label("Remove access", systemImage: "person.badge.minus") }
                                        } label: {
                                            Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).accessibilityLabel("More actions")
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if !v.candidates.isEmpty {
                        SectionTitle("Add")
                        ForEach(v.candidates) { c in
                            Button { editing = EditTarget(id: c.id, title: c.title, powers: [], isNew: true) } label: {
                                LinkRow(icon: "person.badge.plus", title: LocalizedStringKey(c.title), subtitle: LocalizedStringKey(c.username))
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
        .navigationTitle("Access")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Find a person to add")
        .onSubmit(of: .search) { Task { await load() } }
        .onChange(of: search) { _, new in if new.isEmpty { Task { await load() } } }
        .sheet(item: $editing) { target in
            PowersSheet(target: target, catalog: view?.grantable ?? []) { powers in await save(target, powers) }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let (s, i) = (scope, id)
            let q = search.trimmingCharacters(in: .whitespaces)
            let query = q.count >= 2 ? [URLQueryItem(name: "q", value: q)] : []
            view = try await model.call { try await $0.get(AccessView.self, "/api/access/\(s)/\(i)", query: query) }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func save(_ target: EditTarget, _ powers: Set<String>) async -> String? {
        guard await model.authenticate(reason: "Change permissions") else { return "Not confirmed." }
        do {
            let (s, i, u) = (scope, id, target.id)
            try await model.call { try await $0.send("PUT", "/api/access/\(s)/\(i)/\(u)", body: ["powers": powers.sorted()]) }
            notice = "Permissions saved."
            await load()
            return nil
        } catch {
            return describe(error)
        }
    }

    private func remove(_ u: AccessUser) {
        Task {
            guard await model.authenticate(reason: "Remove access for \(u.username)") else { return }
            do {
                let (s, i) = (scope, id)
                try await model.call { try await $0.send("DELETE", "/api/access/\(s)/\(i)/\(u.id)") }
                notice = "Access removed."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct PowersSheet: View {
    @Environment(\.dismiss) private var dismiss
    let target: AppAccessView.EditTarget
    let catalog: [String]
    let save: (Set<String>) async -> String?
    @State private var chosen: Set<String>
    @State private var error: String?
    @State private var busy = false

    init(target: AppAccessView.EditTarget, catalog: [String], save: @escaping (Set<String>) async -> String?) {
        self.target = target
        self.catalog = catalog
        self.save = save
        _chosen = State(initialValue: target.powers)
    }

    var body: some View {
        NavigationStack {
            Screen {
                Text("Access alone lets \(target.title) see the app. Add permissions for anything more.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                Card {
                    VStack(spacing: Spacing.s) {
                        ForEach(catalog, id: \.self) { power in
                            Toggle(humanize(power), isOn: Binding(get: { chosen.contains(power) }, set: { on in
                                if on { chosen.insert(power) } else { chosen.remove(power) }
                            }))
                            .tint(Brand.blue)
                        }
                    }
                }
                if let error { ErrorBanner(text: error) }
                Button {
                    busy = true
                    Task {
                        error = await save(chosen)
                        busy = false
                        if error == nil { dismiss() }
                    }
                } label: { Text(target.isNew ? "Give access" : "Save") }
                .buttonStyle(BrandButtonStyle()).disabled(busy)
            }
            .navigationTitle(target.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }
}

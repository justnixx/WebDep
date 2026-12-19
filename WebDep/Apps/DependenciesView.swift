import SwiftUI

struct DependencyReply: Decodable {
    let groups: [Group]

    struct Group: Decodable, Identifiable {
        let manager: String
        let file: String
        let packages: [Package]
        let note: String?
        var id: String { manager + file }
    }

    struct Package: Decodable, Identifiable {
        let name: String
        let wanted: String
        let installed: String?
        let dev: Bool
        var id: String { name }
    }
}

/// An app's packages, grouped by package manager, with what is installed.
struct DependenciesView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    @State private var data: DependencyReply?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { $0.groups.isEmpty }, emptyTitle: "No dependencies found", emptyIcon: "shippingbox", emptyMessage: "Deploy the app first, then its package list shows here.", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(d.groups) { g in
                        BentoTile(title: LocalizedStringKey("\(g.manager) · \(g.file)"), icon: "shippingbox") {
                            if let n = g.note, !n.isEmpty { Text(n).appText(.caption).foregroundStyle(.secondary) }
                            ForEach(g.packages) { p in
                                HStack {
                                    Text(p.name).appText(.subhead).lineLimit(1)
                                    if p.dev { Badge(text: "dev") }
                                    Spacer(minLength: Spacing.s)
                                    if let v = p.installed { Text(v).appText(.subheadNumeric).foregroundStyle(.secondary) }
                                    else { StatusPill(text: "Not installed", state: .warn) }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Dependencies")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let id = projectID
            data = try await model.call { try await $0.get(DependencyReply.self, "/api/projects/\(id)/dependencies") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

import SwiftUI

/// "Move Apps" on the website: pick an app, then choose the node it should run on.
struct MoveAppsView: View {
    @Environment(LiveStore.self) private var store
    private var overview: Overview? { store.overview }
    private var error: String? { store.overview == nil ? store.failure : nil }

    var body: some View {
        Screen {
            AsyncContent(value: overview?.projects, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No apps yet", emptyIcon: "arrow.left.arrow.right", retry: { await load() }) { list in
                VStack(alignment: .leading, spacing: Spacing.s + 2) {
                    ForEach([Kind.website, .service, .game]) { kind in
                        let rows = list.filter { Kind(project: $0.project) == kind }
                        if !rows.isEmpty {
                            HStack(spacing: Spacing.xs + 2) {
                                Image(systemName: kind.icon).appText(.footnoteStrong)
                                Text(kind.title).appText(.subheadStrong)
                                Text(String(rows.count)).appText(.caption)
                            }
                            .foregroundStyle(.secondary).padding(.top, Spacing.s)
                            ForEach(rows) { item in
                                NavigationLink { AppMoveView(projectID: item.id, name: item.project.name) } label: { AppListRow(item: item) }
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Move Apps")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
    }

    private func load() async { await store.refresh(force: true) }
}

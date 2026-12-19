import SwiftUI

/// "Port Config" on the website: pick a node, then manage its ports or IP addresses.
struct PortConfigView: View {
    @Environment(AppModel.self) private var model
    @State private var nodes: [ClusterNodeInfo]?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: nodes, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No nodes", emptyIcon: "server.rack", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list) { node in
                        BentoTile {
                            Text(node.title).appText(.bodyMedium)
                            HStack(spacing: Spacing.s) {
                                NavigationLink { NodePortsView(node: node) } label: { Label("Ports", systemImage: "number.square").frame(maxWidth: .infinity, minHeight: 44) }
                                    .buttonStyle(ActionButtonStyle())
                                NavigationLink { NodeIPsView(node: node) } label: { Label("IP addresses", systemImage: "network").frame(maxWidth: .infinity, minHeight: 44) }
                                    .buttonStyle(ActionButtonStyle())
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Port Config")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            nodes = try await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

/// "Move Apps" on the website: pick an app, then choose the node it should run on.
struct MoveAppsView: View {
    @Environment(AppModel.self) private var model
    @State private var overview: Overview?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: overview?.projects, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No apps yet", emptyIcon: "arrow.left.arrow.right", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list) { item in
                        NavigationLink { AppMoveView(projectID: item.id, name: item.project.name) } label: { AppListRow(item: item) }
                            .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Move Apps")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            overview = try await model.call { try await $0.get(Overview.self, "/api/overview") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

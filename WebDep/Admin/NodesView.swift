import SwiftUI

struct NodesView: View {
    @Environment(AppModel.self) private var model
    @State private var nodes: [ClusterNodeInfo]?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: nodes, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No nodes", emptyIcon: "server.rack", emptyMessage: "Add a node from the panel.", retry: { await load() }) { nodes in
                VStack(spacing: 10) {
                    ForEach(nodes) { node in
                        NavigationLink { NodeDetailView(node: node) } label: {
                        BentoTile {
                            VStack(alignment: .leading, spacing: Spacing.s + 2) {
                                HStack(spacing: 12) {
                                    IconTile(
                                        systemName: node.isLocal ? "house.fill" : "server.rack",
                                        tint: node.status == "online" ? Brand.blue : .gray)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(node.title).appText(.bodyStrong)
                                        Text([node.region, node.publicIp].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                            .appText(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    StatusPill(text: node.status == "online" ? "Online" : node.status.capitalized, state: node.status == "online" ? .good : .idle)
                                }
                                if let m = node.metrics {
                                    HStack(spacing: 8) {
                                        MeterBar(title: "CPU", fraction: (m.cpuPct ?? 0) / 100, detail: String(format: "%.0f%%", m.cpuPct ?? 0))
                                        MeterBar(title: "Memory", fraction: ratio(m.memUsed, m.memTotal), detail: formatBytes(m.memUsed))
                                        MeterBar(title: "Disk", fraction: ratio(m.diskUsed, m.diskTotal), detail: formatBytes(m.diskUsed))
                                    }
                                }
                                Text("\(node.projectCount ?? 0) apps · \(node.databaseCount ?? 0) databases")
                                    .appText(.caption).foregroundStyle(.secondary)
                            }
                        }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink { EnrollTokensView() } label: { Image(systemName: "plus") }.accessibilityLabel("Add a node")
            }
        }
        .navigationTitle("Servers")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(15))
            }
        }
    }

    private func ratio(_ used: Double?, _ total: Double?) -> Double {
        guard let used, let total, total > 0 else { return 0 }
        return used / total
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

import SwiftUI

/// Live numbers for one node, shown on the node's own page: CPU, memory, disk, network traffic,
/// and for the control node the busiest processes and the cache.
struct NodeLiveSection: View {
    @Environment(AppModel.self) private var model
    let node: ClusterNodeInfo
    @State private var live: ClusterNodeInfo?
    @State private var net: NetworkReply?
    @State private var monitor: MonitorReply?
    private let history = MetricHistory.shared

    private var current: ClusterNodeInfo { live ?? node }
    private var cpuKey: String { "node.cpu.\(node.id)" }

    var body: some View {
        VStack(spacing: Spacing.s + 2) {
            if let m = current.metrics {
                BentoTile(title: "CPU", icon: "cpu") {
                    HStack(alignment: .firstTextBaseline) {
                        BigNumber(value: String(format: (m.cpuPct ?? 0) < 10 ? "%.1f" : "%.0f", m.cpuPct ?? 0), unit: "%")
                        Spacer()
                        if let cores = monitor?.cpu.cores { Text("\(cores) cores").appText(.caption).foregroundStyle(.secondary) }
                    }
                    LiveSpark(points: history.points(cpuKey), ceiling: 100, height: 52)
                }
                HStack(spacing: Spacing.s + 2) {
                    usage("Memory", "memorychip", m.memUsed, m.memTotal)
                    usage("Disk", "internaldrive", m.diskUsed, m.diskTotal)
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if let net {
                BentoTile(title: "Network", icon: "arrow.up.arrow.down") {
                    HStack(alignment: .top, spacing: Spacing.m) {
                        rate("Download", net.inboundBps, net.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.inboundBps) } ?? [], Brand.blue)
                        rate("Upload", net.outboundBps, net.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.outboundBps) } ?? [], .indigo)
                    }
                    Text("Total \(formatBytes(net.totalRxBytes)) received, \(formatBytes(net.totalTxBytes)) sent since the server started.").appText(.caption).foregroundStyle(.secondary)
                }
            }
            if let procs = monitor?.processes, !procs.isEmpty {
                BentoTile(title: "Busiest processes", icon: "list.number") {
                    ForEach(procs.sorted { $0.cpu > $1.cpu }.prefix(5)) { p in
                        HStack {
                            Text(p.name).appText(.subhead).lineLimit(1)
                            Spacer()
                            Text(String(format: "%.1f%%", p.cpu)).appText(.subheadNumeric)
                            Text(formatBytes(p.memory)).appText(.caption).foregroundStyle(.secondary).frame(width: 70, alignment: .trailing)
                        }
                    }
                }
            }
            if let c = monitor?.cache, let rate = c.hitRatePct {
                BentoTile(title: "Panel cache", icon: "bolt") {
                    BigNumber(value: String(format: "%.0f", rate), unit: "% answered from memory")
                    LevelBar(fraction: rate / 100, tint: .statusSuccess)
                    Text("\((c.hits ?? 0).formatted()) answered from memory, \((c.misses ?? 0).formatted()) read from the database").appText(.caption).foregroundStyle(.secondary)
                    Text("The panel keeps recent answers for a few seconds so busy screens load fast. A low number is normal: answers expire quickly and are dropped whenever something changes.").appText(.caption).foregroundStyle(.tertiary)
                }
            }
        }
        .task(id: node.id) {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func usage(_ title: LocalizedStringKey, _ icon: String, _ used: Double?, _ total: Double?) -> some View {
        let frac = (total ?? 0) > 0 ? (used ?? 0) / (total ?? 1) : 0
        return BentoTile(title: title, icon: icon) {
            BigNumber(value: String(format: "%.0f", frac * 100), unit: "%")
            LevelBar(fraction: frac, tint: frac > 0.85 ? .statusWarning : Brand.blue)
            Text("\(formatBytes(used)) of \(formatBytes(total))").appText(.micro).foregroundStyle(.secondary)
        }
    }

    private func rate(_ title: String, _ now: Double, _ series: [SamplePoint], _ tint: Color) -> some View {
        let r = formatRate(now)
        return VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(title).appText(.micro).foregroundStyle(.secondary)
            BigNumber(value: r.value, unit: r.unit, size: 20)
            LiveSpark(points: series, tint: tint, height: 44, smoothing: 0.3, format: { let f = formatRate($0); return "\(f.value) \(f.unit)" })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func load() async {
        let id = node.id
        if let list = try? await model.call({ try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) {
            live = list.first { $0.id == id }
            history.record(cpuKey, live?.metrics?.cpuPct)
        }
        net = try? await model.call { try await $0.get(NetworkReply.self, "/api/overview/network", query: [URLQueryItem(name: "nodeId", value: String(id))]) }
        if node.isLocal { monitor = try? await model.call { try await $0.get(MonitorReply.self, "/api/monitor") } }
    }
}

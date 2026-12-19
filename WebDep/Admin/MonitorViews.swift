import SwiftUI

/// Live view of the panel's machine: CPU, memory, disk, busiest processes and cache.
struct MonitorView: View {
    @Environment(AppModel.self) private var model
    @State private var data: MonitorReply?
    @State private var error: String?
    private let history = MetricHistory.shared

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { _ in false }, emptyTitle: "", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    BentoTile(title: "CPU", icon: "cpu") {
                        HStack(alignment: .firstTextBaseline) {
                            BigNumber(value: String(format: "%.0f", d.cpu.pct), unit: "%")
                            Spacer()
                            Text("\(d.cpu.cores) cores").appText(.caption).foregroundStyle(.secondary)
                        }
                        LiveSpark(points: history.points("mon.cpu"), ceiling: 100, height: 56)
                    }
                    HStack(spacing: Spacing.s + 2) {
                        usageTile("Memory", "memorychip", d.memory)
                        if let disk = d.disk { usageTile("Disk", "internaldrive", disk) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    if let up = d.uptimeS {
                        BentoTile(title: "Running for", icon: "clock") { BigNumber(value: formatDuration(up)) }
                    }
                    if let procs = d.processes, !procs.isEmpty {
                        BentoTile(title: "Busiest processes", icon: "list.number") {
                            ForEach(procs.sorted { $0.cpu > $1.cpu }.prefix(6)) { p in
                                HStack {
                                    Text(p.name).appText(.subhead).lineLimit(1)
                                    Spacer()
                                    Text(String(format: "%.1f%%", p.cpu)).appText(.subheadNumeric)
                                    Text(formatBytes(p.memory)).appText(.caption).foregroundStyle(.secondary).frame(width: 70, alignment: .trailing)
                                }
                            }
                        }
                    }
                    if let c = d.cache, let rate = c.hitRatePct {
                        BentoTile(title: "Cache", icon: "bolt") {
                            BigNumber(value: String(format: "%.0f", rate), unit: "% hit rate")
                            LevelBar(fraction: rate / 100, tint: .statusSuccess)
                            Text("\(c.hits ?? 0) hits, \(c.misses ?? 0) misses").appText(.caption).foregroundStyle(.secondary)
                        }
                    }
                    if let host = d.system?.hostname, !host.isEmpty {
                        Text([host, d.system?.platform].compactMap { $0 }.joined(separator: " · ")).appText(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .navigationTitle("Monitor")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func usageTile(_ title: LocalizedStringKey, _ icon: String, _ u: MonitorReply.Usage) -> some View {
        BentoTile(title: title, icon: icon) {
            BigNumber(value: String(format: "%.0f", u.pct), unit: "%")
            LevelBar(fraction: u.pct / 100, tint: u.pct > 85 ? .statusWarning : Brand.blue)
            Text("\(formatBytes(u.used)) of \(formatBytes(u.total))").appText(.micro).foregroundStyle(.secondary)
        }
    }

    private func load() async {
        do {
            let d = try await model.call { try await $0.get(MonitorReply.self, "/api/monitor") }
            data = d
            history.record("mon.cpu", d.cpu.pct)
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

/// Download and upload speed with a short history.
struct NetworkView: View {
    @Environment(AppModel.self) private var model
    @State private var data: NetworkReply?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { _ in false }, emptyTitle: "", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    rateTile("Download", "arrow.down.circle", d.inboundBps, d.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.inboundBps) } ?? [], Brand.blue)
                    rateTile("Upload", "arrow.up.circle", d.outboundBps, d.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.outboundBps) } ?? [], .indigo)
                    HStack(spacing: Spacing.s + 2) {
                        BentoTile(title: "Received", icon: "tray.and.arrow.down") { BigNumber(value: formatBytes(d.totalRxBytes)) }
                        BentoTile(title: "Sent", icon: "paperplane") { BigNumber(value: formatBytes(d.totalTxBytes)) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Text("Totals are since the server started.").appText(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("Network")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    private func rateTile(_ title: LocalizedStringKey, _ icon: String, _ now: Double, _ series: [SamplePoint], _ tint: Color) -> some View {
        let r = formatRate(now)
        return BentoTile(title: title, icon: icon) {
            BigNumber(value: r.value, unit: r.unit)
            LiveSpark(points: series, tint: tint, height: 56, smoothing: 0.3, format: { let r = formatRate($0); return "\(r.value) \(r.unit)" })
        }
    }

    private func load() async {
        do {
            data = try await model.call { try await $0.get(NetworkReply.self, "/api/overview/network") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

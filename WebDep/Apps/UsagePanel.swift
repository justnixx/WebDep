import SwiftUI

/// Live numbers for the one thing that is open: CPU, memory and disk as figures, and a graph of
/// its own network traffic. Used by app and database screens.
struct UsagePanel: View {
    @Environment(LiveStore.self) private var store
    @Environment(AppModel.self) private var model
    let path: String
    @State private var usage: UsageReply?

    var body: some View {
        VStack(spacing: Spacing.s + 2) {
            HStack(spacing: Spacing.s + 2) {
                BentoTile(title: "CPU", icon: "cpu") {
                    BigNumber(value: usage.map { String(format: $0.cpu.percent < 10 ? "%.1f" : "%.0f", $0.cpu.percent) } ?? "–", unit: "%", size: 22)
                }
                BentoTile(title: "Memory", icon: "memorychip") {
                    BigNumber(value: usage?.ram.formatted ?? "–", size: 22)
                }
                BentoTile(title: "Disk", icon: "internaldrive") {
                    BigNumber(value: usage?.disk.formatted ?? "–", size: 22)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            if let net = usage?.network {
                BentoTile(title: "Network", icon: "arrow.up.arrow.down") {
                    HStack(alignment: .top, spacing: Spacing.m) {
                        rate("Download", net.inboundBps, net.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.inboundBps) } ?? [], Brand.blue)
                        rate("Upload", net.outboundBps, net.history?.map { SamplePoint(t: Date(timeIntervalSince1970: $0.ts / 1000), v: $0.outboundBps) } ?? [], .indigo)
                    }
                }
            }
        }
        .task(id: path) {
            while !Task.isCancelled {
                if let u = try? await model.call({ try await $0.get(UsageReply.self, path) }) { usage = u }
                await store.tick(5)
            }
        }
    }

    private func rate(_ title: String, _ now: Double, _ series: [SamplePoint], _ tint: Color) -> some View {
        let r = formatRate(now)
        return VStack(alignment: .leading, spacing: Spacing.xs) {
            Text(title).appText(.micro).foregroundStyle(.secondary)
            BigNumber(value: r.value, unit: r.unit, size: 20)
            LiveSpark(points: series, tint: tint, height: 40, smoothing: 0.3,
                      format: { let f = formatRate($0); return "\(f.value) \(f.unit)" })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

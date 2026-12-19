import SwiftUI

struct UptimeView: View {
    @Environment(AppModel.self) private var model
    @State private var targets: [UptimeTarget]?
    @State private var error: String?

    @State private var kinds: [Int: Kind] = [:]

    private static let groups: [(title: String, kind: String?, game: Bool)] = [
        ("Infrastructure", nil, false),
        ("Websites", "website", false),
        ("Services", "service", false),
        ("Games", "service", true),
        ("Databases", "database", false),
    ]

    private func targets(in group: (title: String, kind: String?, game: Bool)) -> [UptimeTarget] {
        (targets ?? []).filter { t in
            guard let kind = group.kind else { return ["panel", "node"].contains(t.kind) }
            guard t.kind == kind else { return false }
            if kind == "service" { return (kinds[t.targetId] == .game) == group.game }
            return true
        }
    }

    private var average: Double? {
        let v = (targets ?? []).compactMap(\.uptime24h)
        return v.isEmpty ? nil : v.reduce(0, +) / Double(v.count)
    }

    private var downCount: Int { (targets ?? []).filter { $0.state == "down" }.count }

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let targets, !targets.isEmpty {
                BentoTile(title: "Last 24 hours", icon: "waveform.path.ecg") {
                    HStack(alignment: .firstTextBaseline) {
                        BigNumber(value: average.map { percentText($0) } ?? "–")
                        Spacer()
                        StatusPill(text: downCount == 0 ? "All up" : "\(downCount) down", state: downCount == 0 ? .good : .bad)
                    }
                }
            }
            ForEach(Self.groups, id: \.title) { group in
                let rows = targets(in: group)
                if !rows.isEmpty {
                    VStack(alignment: .leading, spacing: Spacing.s + 2) {
                        Text(group.title).appText(.subheadStrong).foregroundStyle(.secondary)
                        ForEach(rows) { row in BentoTile { UptimeRow(target: row) } }
                    }
                }
            }
            if let targets, targets.isEmpty {
                EmptyStateView(title: "Nothing is monitored yet", icon: "waveform.path.ecg", message: "Apps and servers show up here once they exist.")
            }
        }
        .navigationTitle("Uptime")
        .refreshable { await load() }
        .overlay { if targets == nil && error == nil { ProgressView() } }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    private func load() async {
        do {
            targets = try await model.call { try await $0.get(UptimeResponse.self, "/api/uptime") }.targets
            kinds = await KindDirectory.load(model)
            error = nil
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
        }
    }
}

func percentText(_ value: Double) -> String {
    value >= 99.995 || value == 0 ? String(format: "%.0f%%", value) : String(format: "%.1f%%", value)
}

struct UptimeRow: View {
    let target: UptimeTarget

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s + 2) {
            HStack(spacing: Spacing.s) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(target.name).appText(.bodyMedium)
                    Text(target.sub).appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: Spacing.s)
                StatusPill(text: stateText, state: pillState)
            }
            UptimeBar(slots: target.bar)
            HStack {
                Text(target.uptime24h.map { "\(percentText($0)) today" } ?? "No data yet").appText(.caption)
                Spacer()
                Text(target.uptime30d.map { "\(percentText($0)) over 30 days" } ?? "").appText(.caption).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private var stateText: String {
        switch target.state {
        case "up": "Up"
        case "down": "Down"
        case "maintenance": "Maintenance"
        case "stopped": "Stopped"
        default: "Checking"
        }
    }

    private var pillState: StatusPill.State {
        switch target.state {
        case "up": .good
        case "down": .bad
        case "maintenance", "stopped": .warn
        default: .idle
        }
    }
}

struct UptimeBar: View {
    let slots: [Double?]

    var body: some View {
        HStack(spacing: 1) {
            ForEach(Array(slots.enumerated()), id: \.offset) { _, value in
                RoundedRectangle(cornerRadius: 2)
                    .fill(color(value))
                    .frame(height: 22)
            }
        }
        .accessibilityHidden(true)
    }

    private func color(_ value: Double?) -> Color {
        guard let value else { return Color.gray.opacity(0.25) }
        if value >= 99.9 { return .green }
        if value >= 95 { return .orange }
        return .red
    }
}

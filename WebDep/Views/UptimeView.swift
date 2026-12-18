import SwiftUI

struct UptimeView: View {
    @Environment(AppModel.self) private var model
    @State private var targets: [UptimeTarget]?
    @State private var error: String?

    private static let groups: [(title: String, kinds: Set<String>)] = [
        ("Infrastructure", ["panel", "node"]),
        ("Websites", ["website"]),
        ("Services", ["service"]),
        ("Databases", ["database"]),
    ]

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            ForEach(Self.groups, id: \.title) { group in
                let rows = (targets ?? []).filter { group.kinds.contains($0.kind) }
                if !rows.isEmpty {
                    VStack(spacing: 10) {
                        SectionTitle(group.title)
                        ForEach(rows) { row in Card { UptimeRow(target: row) } }
                    }
                }
            }
            if let targets, targets.isEmpty {
                Card { Text("Nothing is monitored yet.").foregroundStyle(.secondary) }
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
            error = nil
        } catch {
            if !(error is CancellationError) { self.error = error.localizedDescription }
        }
    }
}

struct UptimeRow: View {
    let target: UptimeTarget

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Circle().fill(stateColor).frame(width: 10, height: 10)
                VStack(alignment: .leading, spacing: 1) {
                    Text(target.name)
                    Text(target.sub).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 1) {
                    Text(percent(target.uptime24h)).font(.subheadline.monospacedDigit())
                    Text("30d \(percent(target.uptime30d))").font(.caption2).foregroundStyle(.secondary)
                }
            }
            UptimeBar(slots: target.bar)
        }
        .padding(.vertical, 2)
    }

    private var stateColor: Color {
        switch target.state {
        case "up": .green
        case "down": .red
        case "maintenance": .orange
        default: .gray
        }
    }

    private func percent(_ value: Double?) -> String {
        guard let value else { return "–" }
        return value >= 99.995 || value == 0 ? String(format: "%.0f%%", value) : String(format: "%.2f%%", value)
    }
}

struct UptimeBar: View {
    let slots: [Double?]

    var body: some View {
        HStack(spacing: 1) {
            ForEach(Array(slots.enumerated()), id: \.offset) { _, value in
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(color(value))
                    .frame(height: 14)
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

import SwiftUI

/// Resource limits of every app, as the website's App Configs page shows them.
struct AppConfigsView: View {
    @Environment(AppModel.self) private var model
    @State private var data: LimitsReply?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { $0.limits.isEmpty }, emptyTitle: "No apps yet", emptyIcon: "gauge.with.needle", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    if let e = d.enforcement {
                        BentoTile(title: "Limits", icon: "gauge.with.needle") {
                            StatusPill(text: e.works == true ? "Enforced" : "Not enforced", state: e.works == true ? .good : .warn)
                            if let r = e.reason, !r.isEmpty { Text(r).appText(.caption).foregroundStyle(.secondary) }
                        }
                    }
                    ForEach(d.limits) { row in
                        BentoTile {
                            HStack {
                                Text(row.name).appText(.bodyMedium)
                                Spacer()
                                Text(row.kind.capitalized).appText(.caption).foregroundStyle(.secondary)
                            }
                            HStack(spacing: Spacing.m) {
                                chip("CPU", row.cpu, "%")
                                chip("Memory", row.memoryMb, " MB")
                                chip("Disk", row.diskMb, " MB")
                                chip("Backups", row.backups, "")
                            }
                        }
                    }
                    Text("Change an app's limits from its own page, under More, Limits and more.").appText(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("App Configs")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func chip(_ name: String, _ value: Double?, _ unit: String) -> some View {
        VStack(alignment: .leading, spacing: Spacing.xxs) {
            Text(name).appText(.micro).foregroundStyle(.secondary)
            Text((value ?? 0) > 0 ? "\(Int(value ?? 0))\(unit)" : "No limit").appText(.footnoteStrong)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func load() async {
        do {
            data = try await model.call { try await $0.get(LimitsReply.self, "/api/limits") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct LimitAlertsView: View {
    @Environment(AppModel.self) private var model
    @State private var events: [LimitEventsReply.Event]?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: events, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No alerts", emptyIcon: "bell", emptyMessage: "You will see an alert here when an app hits one of its limits.", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list.reversed()) { e in
                        BentoTile {
                            HStack {
                                Text(e.appName ?? "App").appText(.bodyMedium)
                                Spacer()
                                if e.stopped == true { StatusPill(text: "Stopped", state: .warn) }
                            }
                            if let m = e.message { Text(m).appText(.footnote).foregroundStyle(.secondary) }
                            if let ts = e.ts { Text(epochDate(Int(ts)).formatted(date: .abbreviated, time: .shortened)).appText(.micro).foregroundStyle(.tertiary) }
                        }
                    }
                }
            }
        }
        .navigationTitle("Limit alerts")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            events = try await model.call { try await $0.get(LimitEventsReply.self, "/api/limit-events", query: [URLQueryItem(name: "since", value: "0")]) }.events
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct WebServerView: View {
    @Environment(AppModel.self) private var model
    @State private var data: WebServerStatus?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { _ in false }, emptyTitle: "", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    BentoTile(title: "Web server (Caddy)", icon: "network") {
                        StatusPill(text: d.running == true ? "Running" : "Not running", state: d.running == true ? .good : .bad)
                        if let v = d.version, !v.isEmpty { Text(v.split(separator: " ").first.map(String.init) ?? v).appText(.caption).foregroundStyle(.secondary) }
                    }
                    BentoTile {
                        row("Installed", d.installed == true)
                        row("Starts with the panel", d.active == true)
                    }
                }
            }
        }
        .navigationTitle("Web server")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func row(_ title: String, _ yes: Bool) -> some View {
        HStack {
            Text(title).appText(.subhead)
            Spacer()
            Image(systemName: yes ? "checkmark.circle.fill" : "xmark.circle").foregroundStyle(yes ? Color.statusSuccess : .secondary)
                .accessibilityLabel(yes ? "Yes" : "No")
        }
    }

    private func load() async {
        do {
            data = try await model.call { try await $0.get(WebServerStatus.self, "/api/caddy/status") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct UpdateStatusView: View {
    @Environment(AppModel.self) private var model
    @State private var data: UpdateStatusReply?
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: data, error: error, isEmpty: { _ in false }, emptyTitle: "", retry: { await load() }) { d in
                VStack(spacing: Spacing.s + 2) {
                    BentoTile {
                        HStack(spacing: Spacing.m + 2) {
                            RingGauge(fraction: (d.progress ?? 0) / 100, tint: d.status == "error" ? .statusDanger : Brand.blue, label: "\(Int(d.progress ?? 0))%")
                            VStack(alignment: .leading, spacing: Spacing.xxs) {
                                Text(title(d.status)).appText(.headline)
                                Text(d.step).appText(.footnote).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                    }
                    if let e = d.error, !e.isEmpty { ErrorBanner(text: e) }
                    if let logs = d.logs, !logs.isEmpty {
                        BentoTile(title: "Log", icon: "text.alignleft") {
                            ForEach(Array(logs.suffix(30).enumerated()), id: \.offset) { _, line in
                                Text(line).appText(.monoSmall).frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Update progress")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }

    private func title(_ status: String) -> String {
        switch status {
        case "idle": "No update running"
        case "in_progress": "Updating"
        case "restarting": "Restarting"
        case "success": "Update finished"
        case "error": "Update failed"
        default: status.capitalized
        }
    }

    private func load() async {
        do {
            data = try await model.call { try await $0.get(UpdateStatusReply.self, "/api/system/update/status") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

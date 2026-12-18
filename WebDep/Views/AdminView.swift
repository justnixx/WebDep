import SwiftUI

/// Panel administration: version and restart, accounts, the audit log and cluster nodes.
/// Every screen here is checked by the panel against the signed-in account's powers; an account
/// without them just sees the panel's refusal message.
struct AdminView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen {
            VStack(spacing: 10) {
                NavigationLink { PanelStatusView() } label: { LinkRow(icon: "server.rack", title: "Panel") }
                NavigationLink { UsersView() } label: { LinkRow(icon: "person.2.fill", title: "Users") }
                NavigationLink { AuditView() } label: { LinkRow(icon: "list.bullet.rectangle", title: "Audit log") }
                NavigationLink { NodesView() } label: { LinkRow(icon: "point.3.connected.trianglepath.dotted", title: "Nodes") }
            }
            .buttonStyle(.plain)

            Card {
                VStack(alignment: .leading, spacing: 10) {
                    InfoRow(label: "Connected to", value: model.serverURL?.host ?? "")
                    InfoRow(label: "This device", value: model.deviceName)
                }
            }
            Button(role: .destructive) {
                Task { await model.signOut() }
            } label: {
                Label("Sign out and forget this device", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
            Text("Signing out ends this device's session on the panel.")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .navigationTitle("Admin")
    }
}

struct PanelStatusView: View {
    @Environment(AppModel.self) private var model
    @State private var version: PanelVersion?
    @State private var error: String?
    @State private var notice: String?
    @State private var confirmRestart = false
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if let v = version {
                Card {
                    VStack(spacing: 10) {
                        InfoRow(label: "Version", value: v.currentVersion ?? "–")
                        InfoRow(label: "Channel", value: (v.channel ?? "stable").capitalized)
                        InfoRow(label: "Latest in channel", value: v.remoteVersion ?? "–")
                        InfoRow(label: "Update", value: updateText(v))
                    }
                }
                if let check = v.checkError, !check.isEmpty {
                    Text(check).font(.footnote).foregroundStyle(.orange)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Text("Updates and the release channel are changed from the panel in a browser.")
                .font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(role: .destructive) { confirmRestart = true } label: {
                Label("Restart panel", systemImage: "arrow.clockwise")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
            .disabled(busy)
        }
        .navigationTitle("Panel")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog("Restart the panel?", isPresented: $confirmRestart, titleVisibility: .visible) {
            Button("Restart", role: .destructive) { restart() }
        } message: {
            Text("The panel is unreachable for a few seconds. Running apps keep running.")
        }
        .refreshable { await load() }
        .overlay { if version == nil && error == nil { ProgressView() } }
        .task { await load() }
    }

    private func updateText(_ v: PanelVersion) -> String {
        if v.updateInProgress == true { return "Installing…" }
        if v.readyToRestart == true { return "Ready to restart" }
        return v.hasUpdate == true ? "Available" : "Up to date"
    }

    private func load() async {
        do {
            version = try await model.call { try await $0.get(PanelVersion.self, "/api/system/version") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func restart() {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Restart the panel") else {
                error = "Not confirmed."
                return
            }
            do {
                try await model.call { try await $0.send("POST", "/api/system/restart") }
                error = nil
                notice = "Restart requested."
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct UsersView: View {
    @Environment(AppModel.self) private var model
    @State private var users: [PanelUser]?
    @State private var error: String?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let users {
                VStack(spacing: 10) {
                    ForEach(users) { user in
                        NavigationLink(value: user.id) {
                            Card {
                                HStack(spacing: 12) {
                                    IconTile(systemName: user.admin ? "person.badge.key.fill" : "person.fill",
                                             tint: user.disabled ? .gray : (user.admin ? .orange : Brand.blue))
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(user.name).font(.body.weight(.semibold))
                                        Text(user.username).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 4) {
                                        if user.disabled { Badge(text: "Disabled", tint: .red) }
                                        else if user.admin { Badge(text: "Admin", tint: .orange) }
                                        if user.totpEnabled == true { Badge(text: "2FA", tint: .green) }
                                    }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Users")
        .navigationBarTitleDisplayMode(.inline)
        .navigationDestination(for: Int.self) { id in
            if let user = users?.first(where: { $0.id == id }) { UserDetailView(user: user) }
        }
        .refreshable { await load() }
        .overlay { if users == nil && error == nil { ProgressView() } }
        .task { await load() }
    }

    private func load() async {
        do {
            users = try await model.call { try await $0.get([PanelUser].self, "/api/users") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct UserDetailView: View {
    enum Action: Identifiable {
        case signOutAll, reset2FA
        var id: Int { self == .signOutAll ? 0 : 1 }
    }

    @Environment(AppModel.self) private var model
    let user: PanelUser
    @State private var sessions: [UserSession]?
    @State private var error: String?
    @State private var notice: String?
    @State private var pending: Action?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            Card {
                VStack(spacing: 10) {
                    InfoRow(label: "Username", value: user.username)
                    if let email = user.email, !email.isEmpty { InfoRow(label: "Email", value: email) }
                    InfoRow(label: "Role", value: user.admin ? "Admin" : "User")
                    InfoRow(label: "Two-factor", value: user.totpEnabled == true ? "On" : "Off")
                    if let last = user.lastLoginAt, last > 0 {
                        InfoRow(label: "Last sign-in", value: epochDate(last).formatted(date: .abbreviated, time: .shortened))
                    }
                }
            }

            SectionTitle("Sessions")
            if let sessions, !sessions.isEmpty {
                VStack(spacing: 10) {
                    ForEach(sessions) { s in
                        Card {
                            HStack(spacing: 12) {
                                IconTile(systemName: s.device ? "iphone" : "desktopcomputer", tint: s.device ? Brand.cyan : Brand.blue)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(label(for: s)).font(.subheadline.weight(.medium)).lineLimit(1)
                                    Text("\(s.ip) · active \(epochDate(s.lastActiveAt).formatted(.relative(presentation: .named)))")
                                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }
                                Spacer()
                                Button { revoke(s) } label: { Image(systemName: "xmark.circle.fill") }
                                    .foregroundStyle(.secondary)
                                    .accessibilityLabel("Sign out this session")
                            }
                        }
                    }
                }
            } else if sessions != nil {
                Card { Text("No active sessions.").foregroundStyle(.secondary) }
            }

            VStack(spacing: 10) {
                Button { pending = .signOutAll } label: {
                    Label("Sign out everywhere", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .buttonStyle(ActionButtonStyle(tint: .orange))
                if user.totpEnabled == true {
                    Button { pending = .reset2FA } label: {
                        Label("Reset two-factor", systemImage: "lock.rotation")
                    }
                    .buttonStyle(ActionButtonStyle(tint: .red))
                }
            }
        }
        .navigationTitle(user.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            pending == .reset2FA ? "Reset two-factor for \(user.username)?" : "Sign \(user.username) out everywhere?",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible
        ) {
            if let action = pending {
                Button(action == .reset2FA ? "Reset two-factor" : "Sign out everywhere", role: .destructive) { run(action) }
            }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func label(for s: UserSession) -> String {
        if s.device { return s.userAgent.isEmpty ? "Mobile app" : s.userAgent }
        return s.userAgent.isEmpty ? "Browser" : s.userAgent
    }

    private func load() async {
        do {
            let id = user.id
            sessions = try await model.call { try await $0.get(UserSessionList.self, "/api/users/\(id)/sessions") }.sessions
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func revoke(_ s: UserSession) {
        Task {
            guard await model.authenticate(reason: "Sign out a session of \(user.username)") else { return }
            do {
                let id = user.id
                try await model.call { try await $0.send("DELETE", "/api/users/\(id)/sessions/\(s.ref)") }
                notice = "Session signed out."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func run(_ action: Action) {
        Task {
            guard await model.authenticate(reason: action == .reset2FA ? "Reset two-factor" : "Sign out everywhere") else { return }
            do {
                let id = user.id
                switch action {
                case .signOutAll: try await model.call { try await $0.send("DELETE", "/api/users/\(id)/sessions") }
                case .reset2FA: try await model.call { try await $0.send("POST", "/api/users/\(id)/reset-2fa") }
                }
                notice = action == .reset2FA ? "Two-factor reset." : "Signed out everywhere."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct AuditView: View {
    @Environment(AppModel.self) private var model
    @State private var entries: [AuditEntry]?
    @State private var error: String?
    @State private var search = ""

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let entries {
                if entries.isEmpty {
                    Card { Text("Nothing recorded.").foregroundStyle(.secondary) }
                } else {
                    LazyVStack(spacing: 10) {
                        ForEach(entries) { entry in
                            Card {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack {
                                        Text(entry.action).font(.subheadline.weight(.semibold))
                                        Spacer()
                                        Text(epochDate(entry.ts).formatted(date: .abbreviated, time: .shortened))
                                            .font(.caption2).foregroundStyle(.secondary)
                                    }
                                    Text(summary(entry)).font(.caption).foregroundStyle(.secondary)
                                    if let d = entry.detail, !d.isEmpty {
                                        Text(d).font(.caption).lineLimit(3)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Audit log")
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $search, prompt: "Search actions, people, targets")
        .onSubmit(of: .search) { Task { await load() } }
        .onChange(of: search) { _, new in if new.isEmpty { Task { await load() } } }
        .refreshable { await load() }
        .overlay { if entries == nil && error == nil { ProgressView() } }
        .task { await load() }
    }

    private func summary(_ e: AuditEntry) -> String {
        var parts = [e.actor]
        if let t = e.target, !t.isEmpty { parts.append(t) }
        if let ip = e.ip, !ip.isEmpty { parts.append(ip) }
        return parts.joined(separator: " · ")
    }

    private func load() async {
        do {
            var query = [URLQueryItem(name: "limit", value: "100")]
            let q = search.trimmingCharacters(in: .whitespaces)
            if !q.isEmpty { query.append(URLQueryItem(name: "q", value: q)) }
            entries = try await model.call { client in
                let data = try await client.send("GET", "/api/audit", query: query)
                if let list = try? JSONCoding.decoder.decode([AuditEntry].self, from: data) { return list }
                struct Wrapped: Decodable { let items: [AuditEntry] }
                return try JSONCoding.decoder.decode(Wrapped.self, from: data).items
            }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct NodesView: View {
    @Environment(AppModel.self) private var model
    @State private var nodes: [ClusterNodeInfo]?
    @State private var error: String?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let nodes {
                VStack(spacing: 10) {
                    ForEach(nodes) { node in
                        Card {
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(spacing: 12) {
                                    IconTile(systemName: node.isLocal ? "house.fill" : "server.rack",
                                             tint: node.status == "online" ? Brand.blue : .gray)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(node.title).font(.body.weight(.semibold))
                                        Text([node.region, node.publicIp].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Badge(text: node.status.capitalized, tint: node.status == "online" ? .green : .gray)
                                }
                                if let m = node.metrics {
                                    HStack(spacing: 8) {
                                        MeterBar(title: "CPU", fraction: (m.cpuPct ?? 0) / 100, detail: String(format: "%.0f%%", m.cpuPct ?? 0))
                                        MeterBar(title: "Memory", fraction: ratio(m.memUsed, m.memTotal), detail: formatBytes(m.memUsed))
                                        MeterBar(title: "Disk", fraction: ratio(m.diskUsed, m.diskTotal), detail: formatBytes(m.diskUsed))
                                    }
                                }
                                Text("\(node.projectCount ?? 0) apps · \(node.databaseCount ?? 0) databases")
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Nodes")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .overlay { if nodes == nil && error == nil { ProgressView() } }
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

struct MeterBar: View {
    let title: String
    let fraction: Double
    let detail: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption2).foregroundStyle(.secondary)
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Color.gray.opacity(0.2))
                    Capsule().fill(fraction > 0.9 ? Color.red : (fraction > 0.75 ? Color.orange : Brand.blue))
                        .frame(width: geo.size.width * min(max(fraction, 0), 1))
                }
            }
            .frame(height: 6)
            Text(detail).font(.caption2.monospacedDigit())
        }
        .frame(maxWidth: .infinity)
    }
}

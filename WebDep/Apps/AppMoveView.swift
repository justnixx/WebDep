import SwiftUI

/// Move an app to another node and follow the migration.
struct AppMoveView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let name: String
    @State private var nodes: [ClusterNodeInfo] = []
    @State private var migrations: [JSONValue]?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            Card {
                HStack {
                    Text("Move \(name) to").appText(.subhead)
                    Spacer()
                    Menu {
                        ForEach(nodes.filter { $0.status == "online" }) { node in
                            Button(node.title) { move(to: node) }
                        }
                    } label: { Text("Choose a node").appText(.subheadStrong) }
                }
            }
            Text("The app is copied to the new node. If its domains point somewhere else, check DNS and complete the move here when the new address is live.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            if let migrations, !migrations.isEmpty {
                SectionTitle("Migrations")
                ForEach(Array(migrations.enumerated()), id: \.offset) { _, m in
                    VStack(spacing: Spacing.s + 2) {
                        migrationCard(m)
                        if case .object(let o) = m, let id = o["id"]?.text, case .some(let status) = o["status"]?.text, ["awaiting_dns", "pending", "running", "ready"].contains(where: { status.contains($0) }) {
                            HStack(spacing: Spacing.s + 2) {
                                Button { act(id, "check-dns", "DNS checked.") } label: { Text("Check DNS") }.buttonStyle(ActionButtonStyle())
                                Button { act(id, "complete", "Move completed.") } label: { Text("Complete") }.buttonStyle(ActionButtonStyle(tint: .green))
                                Button(role: .destructive) { act(id, "abort", "Move aborted.") } label: { Text("Abort") }.buttonStyle(ActionButtonStyle(tint: .red))
                            }
                            .disabled(busy)
                        }
                    }
                }
            }
        }
        .navigationTitle("Move to a node")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func migrationCard(_ m: JSONValue) -> some View {
        guard case .object(let o) = m else { return AnyView(EmptyView()) }
        let status = o["status"]?.text ?? ""
        let stage = o["stage"]?.text ?? ""
        let from = o["fromNodeName"]?.text ?? "?", to = o["toNodeName"]?.text ?? "?"
        var verified = false
        if case .some(.bool(let b)) = o["dnsVerified"] { verified = b }
        let state: StatusPill.State = ["failed", "aborted"].contains(status) ? .bad : (["completed", "done", "success"].contains(status) ? .good : .warn)
        return AnyView(BentoTile {
            HStack {
                Text("\(from) to \(to)").appText(.bodyMedium)
                Spacer()
                StatusPill(text: humanize(status), state: state)
            }
            if !stage.isEmpty && stage != "–" { Text("Step: \(humanize(stage))").appText(.caption).foregroundStyle(.secondary) }
            if verified { Text("DNS is verified").appText(.caption).foregroundStyle(Color.statusSuccess) }
            if let err = o["error"]?.text, !err.isEmpty, err != "–" { Text(err).appText(.caption).foregroundStyle(Color.statusDanger) }
        })
    }

    private func load() async {
        nodes = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? []
        let id = projectID
        migrations = try? await model.call { try await $0.get([JSONValue].self, "/api/projects/\(id)/migrations") }
    }

    private func move(to node: ClusterNodeInfo) {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Move \(name) to \(node.title)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/move", body: ["targetNodeId": node.id, "autoCutoverWithoutDns": false]) }
                notice = "Move started."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func act(_ id: String, _ verb: String, _ done: String) {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Update the migration") else { return }
            do {
                try await model.call { try await $0.send("POST", "/api/migrations/\(id)/\(verb)") }
                notice = done
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

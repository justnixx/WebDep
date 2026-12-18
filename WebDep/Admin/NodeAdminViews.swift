import SwiftUI
import UIKit

struct NodeDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let node: ClusterNodeInfo
    @State private var name: String
    @State private var others: [ClusterNodeInfo] = []
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var confirmDelete = false
    @State private var typed = ""

    init(node: ClusterNodeInfo) {
        self.node = node
        _name = State(initialValue: node.displayName ?? "")
    }

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            Card {
                VStack(spacing: Spacing.s + 2) {
                    InfoRow(label: "Status", value: node.status.capitalized)
                    if let ip = node.publicIp, !ip.isEmpty { InfoRow(label: "Public IP", value: ip) }
                    if let v = node.nodeVersion, !v.isEmpty { InfoRow(label: "Version", value: v) }
                    InfoRow(label: "Apps", value: String(node.projectCount ?? 0))
                    InfoRow(label: "Databases", value: String(node.databaseCount ?? 0))
                }
            }
            FieldBox(icon: "textformat") { TextField("Display name (empty uses the node's own)", text: $name) }
            Button { run("PATCH", "", ["displayName": name], "Renamed.", "Rename the node") } label: { Text("Save name") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)

            VStack(spacing: Spacing.s + 2) {
                NavigationLink { JSONScreen(title: "Ports", path: "/api/cluster/nodes/\(node.id)/ports") } label: { LinkRow(icon: "number.square", title: "Ports") }
                NavigationLink { JSONScreen(title: "IP addresses", path: "/api/cluster/nodes/\(node.id)/ips") } label: { LinkRow(icon: "network", title: "IP addresses") }
            }
            .buttonStyle(.plain)

            if !node.isLocal {
                Button { run("POST", "/drain", [:], "Node is draining.", "Drain the node") } label: { Label("Drain (stop new work)", systemImage: "pause.circle") }
                    .buttonStyle(ActionButtonStyle(tint: .orange)).disabled(busy)
                Menu {
                    ForEach(others.filter { $0.id != node.id && $0.status == "online" }) { target in
                        Button(target.title) { run("POST", "/evacuate", ["targetNodeId": target.id], "Evacuation started.", "Move everything off this node") }
                    }
                } label: { Label("Move everything to another node", systemImage: "arrow.right.circle").frame(maxWidth: .infinity, minHeight: 44) }
                    .appText(.subheadStrong).foregroundStyle(Color.statusWarning)
                    .background(Color.statusWarning.opacity(0.13), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                Button(role: .destructive) { confirmDelete = true } label: { Label("Remove node", systemImage: "trash") }
                    .buttonStyle(ActionButtonStyle(tint: .red)).disabled(busy)
            }
            Button { run("POST", "/firewall-sync", [:], "Firewall synced.", "Sync the firewall") } label: { Label("Sync firewall", systemImage: "flame") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            Button { run("POST", "/modules/refresh", [:], "Modules refreshed.", "Refresh modules") } label: { Label("Refresh modules", systemImage: "square.stack.3d.up") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
        }
        .navigationTitle(node.title)
        .navigationBarTitleDisplayMode(.inline)
        .alert("Remove \(node.title)?", isPresented: $confirmDelete) {
            TextField("Type the node name", text: $typed).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Remove", role: .destructive) { remove() }
            Button("Cancel", role: .cancel) { typed = "" }
        } message: {
            Text("The node is removed from the panel. Type \"\(node.title)\" to confirm.")
        }
        .task { others = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? [] }
    }

    private func run(_ method: String, _ suffix: String, _ body: [String: Any], _ done: String, _ reason: String) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: reason) else { return }
            do {
                let id = node.id
                try await model.call { try await $0.send(method, "/api/cluster/nodes/\(id)\(suffix)", body: body.isEmpty ? nil : body) }
                notice = done
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove() {
        guard typed.trimmingCharacters(in: .whitespaces) == node.title else {
            error = "The name did not match, so nothing was removed."
            typed = ""
            return
        }
        typed = ""
        Task {
            guard await model.authenticate(reason: "Remove the node") else { return }
            do {
                let id = node.id
                try await model.call { try await $0.send("DELETE", "/api/cluster/nodes/\(id)") }
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// Tokens that let a new server join the cluster.
struct EnrollTokensView: View {
    @Environment(AppModel.self) private var model
    @State private var tokens: [EnrollToken]?
    @State private var created: EnrollCreated?
    @State private var label = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let created {
                SectionTitle("Join command")
                Text("Run this on the new server. It works once and expires. It is shown only now.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                Card { Text(created.joinCommand).appText(.monoSmall).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                Button {
                    UIPasteboard.general.setItems([[UIPasteboard.typeAutomatic: created.joinCommand]], options: [.expirationDate: Date().addingTimeInterval(120), .localOnly: true])
                } label: { Label("Copy command", systemImage: "doc.on.doc") }
                    .buttonStyle(ActionButtonStyle())
            }
            FieldBox(icon: "tag") { TextField("Label for the new node", text: $label) }
            Button { create() } label: { Text("Create join token") }
                .buttonStyle(BrandButtonStyle()).disabled(busy)
            if let error { ErrorBanner(text: error) }
            AsyncContent(value: tokens, error: nil, isEmpty: { $0.isEmpty }, emptyTitle: "No tokens", emptyIcon: "key", retry: { await load() }) { tokens in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(tokens) { t in
                        Card {
                            HStack(spacing: Spacing.m) {
                                IconTile(systemName: "key", tint: t.used ? .gray : Brand.blue)
                                VStack(alignment: .leading, spacing: Spacing.xxs) {
                                    Text(t.label.isEmpty ? "Token \(t.id)" : t.label).appText(.bodyMedium)
                                    Text(t.used ? "Used" : "Expires \(epochDate(t.expiresAt).formatted(date: .abbreviated, time: .shortened))")
                                        .appText(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                Button(role: .destructive) { delete(t) } label: { Image(systemName: "trash") }
                                    .foregroundStyle(Color.statusDanger).accessibilityLabel("Delete token")
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Join tokens")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        tokens = try? await model.call { try await $0.get([EnrollToken].self, "/api/cluster/enroll-tokens") }
    }

    private func create() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Create a join token") else { return }
            do {
                let l = label
                created = try await model.call { try await $0.postDecoded(EnrollCreated.self, "/api/cluster/enroll-tokens", body: ["label": l]) }
                label = ""
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func delete(_ t: EnrollToken) {
        Task {
            guard await model.authenticate(reason: "Delete a join token") else { return }
            do {
                let id = t.id
                try await model.call { try await $0.send("DELETE", "/api/cluster/enroll-tokens/\(id)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

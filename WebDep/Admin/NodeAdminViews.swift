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

    private var renamed: Bool { name.trimmingCharacters(in: .whitespaces) != (node.displayName ?? "").trimmingCharacters(in: .whitespaces) }

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }

            BentoTile {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(node.title).appText(.title)
                        Text([node.region, node.publicIp].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                            .appText(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    StatusPill(text: node.status == "online" ? "Online" : node.status.capitalized, state: node.status == "online" ? .good : .idle)
                }
                HStack {
                    headerStat("Apps", String(node.projectCount ?? 0))
                    headerStat("Databases", String(node.databaseCount ?? 0))
                    if let up = node.metrics?.uptimeS { headerStat("Up for", formatDuration(up)) }
                    if let v = node.nodeVersion, !v.isEmpty { headerStat("Version", v) }
                }
                .padding(.top, Spacing.xs)
            }

            NodeLiveSection(node: node)

            Text("Manage").appText(.subheadStrong).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.top, Spacing.xs)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: Spacing.s + 2), GridItem(.flexible())], spacing: Spacing.s + 2) {
                NavigationLink { PortManagerScreen(node: node) } label: { ActionTile(icon: "number.square.fill", title: "Ports", subtitle: "Range, open, close", tint: Brand.blue) }
                    .buttonStyle(.plain)
                Button { run("POST", "/firewall-sync", [:], "Firewall synced.", "Sync the firewall") } label: { ActionTile(icon: "flame.fill", title: "Sync firewall", subtitle: "Apply the port rules", tint: .orange) }
                    .buttonStyle(.plain).disabled(busy)
                Button { run("POST", "/modules/refresh", [:], "Modules refreshed.", "Refresh modules") } label: { ActionTile(icon: "square.stack.3d.up.fill", title: "Refresh modules", subtitle: "Check installed tools", tint: .indigo) }
                    .buttonStyle(.plain).disabled(busy)
                if !node.isLocal {
                    Button { run("POST", "/drain", [:], "Node is draining.", "Drain the node") } label: { ActionTile(icon: "pause.circle.fill", title: "Drain", subtitle: "Stop new work", tint: .statusWarning) }
                        .buttonStyle(.plain).disabled(busy)
                    Menu {
                        ForEach(others.filter { $0.id != node.id && $0.status == "online" }) { target in
                            Button(target.title) { run("POST", "/evacuate", ["targetNodeId": target.id], "Evacuation started.", "Move everything off this node") }
                        }
                    } label: { ActionTile(icon: "arrow.right.circle.fill", title: "Move everything", subtitle: "To another node", tint: .statusWarning) }
                        .buttonStyle(.plain)
                }
            }

            BentoTile(title: "Display name", icon: "textformat") {
                HStack(spacing: Spacing.s) {
                    TextField("Empty uses the node's own name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button { run("PATCH", "", ["displayName": name], "Renamed.", "Rename the node") } label: { Text("Save").appText(.subheadStrong).padding(.horizontal, Spacing.m).frame(minHeight: 36) }
                        .buttonStyle(.plain).foregroundStyle(renamed ? Brand.blue : .secondary).disabled(busy || !renamed)
                }
            }

            if !node.isLocal {
                Button(role: .destructive) { confirmDelete = true } label: { Label("Remove node", systemImage: "trash").frame(maxWidth: .infinity, minHeight: 50) }
                    .buttonStyle(ActionButtonStyle(tint: .red)).disabled(busy)
                Text("The node leaves the panel. Its apps are not moved.").appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .navigationTitle(node.title)
        .navigationBarTitleDisplayMode(.inline)
        .appAlert("Remove \(node.title)?", isPresented: $confirmDelete) {
            TextField("Type the node name", text: $typed).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Remove", role: .destructive) { remove() }
            Button("Cancel", role: .cancel) { typed = "" }
        } message: {
            Text("The node is removed from the panel. Type \"\(node.title)\" to confirm.")
        }
        .task { others = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? [] }
    }

    private func headerStat(_ title: String, _ value: String) -> some View {
        VStack(spacing: Spacing.xxs) {
            Text(value).appText(.headline).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            Text(title).appText(.micro).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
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

/// A square tile for one action: a coloured icon, a title and one line saying what it does.
struct ActionTile: View {
    let icon: String
    let title: LocalizedStringKey
    let subtitle: LocalizedStringKey
    var tint: Color = Brand.blue

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Image(systemName: icon).font(.system(size: 18, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 38, height: 38).background(tint.opacity(0.14), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Spacing.xxs) {
                Text(title).appText(.bodyMedium).foregroundStyle(.primary)
                Text(subtitle).appText(.caption).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.leading)
            }
        }
        .padding(Spacing.m + Spacing.xxs)
        .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
        .contentShape(RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}

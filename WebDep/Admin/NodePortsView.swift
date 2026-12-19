import SwiftUI

/// A node's port pool: range, open/close, public/private, add and remove.
struct NodePortsView: View {
    @Environment(AppModel.self) private var model
    let node: ClusterNodeInfo
    @State private var reply: NodePortsReply?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var minText = ""
    @State private var maxText = ""
    @State private var addText = ""

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if let reply {
                if let fw = reply.pool.firewall {
                    Card {
                        InfoRow(label: "Firewall", value: fw.state.capitalized)
                        if let e = fw.error, !e.isEmpty { Text(e).appText(.caption).foregroundStyle(Color.statusDanger) }
                    }
                }
                SectionTitle("Port range")
                HStack(spacing: Spacing.s) {
                    FieldBox(icon: "arrow.down.to.line") { TextField("From", text: $minText).keyboardType(.numberPad) }
                    FieldBox(icon: "arrow.up.to.line") { TextField("To", text: $maxText).keyboardType(.numberPad) }
                }
                Button { setRange() } label: { Text("Save range") }
                    .buttonStyle(ActionButtonStyle()).disabled(busy || Int(minText) == nil || Int(maxText) == nil)

                SectionTitle("Add ports")
                FieldBox(icon: "plus.circle") { TextField("For example 8000-8010, 9090", text: $addText).keyboardType(.numbersAndPunctuation).autocorrectionDisabled() }
                Button { change("POST", "", ["ports": addText], "Ports added.") ; addText = "" } label: { Text("Add") }
                    .buttonStyle(ActionButtonStyle()).disabled(busy || addText.trimmingCharacters(in: .whitespaces).isEmpty)

                SectionTitle("Ports")
                if reply.pool.ports.isEmpty {
                    Text("No ports in the pool yet. Set a range above.").appText(.footnote).foregroundStyle(.secondary)
                }
                ForEach(reply.pool.ports) { p in portRow(p) }
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Ports")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func portRow(_ p: NodePortsReply.PoolPort) -> some View {
        Card {
            HStack(spacing: Spacing.m) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(verbatim: String(p.port)).appText(.bodyMedium)
                    if let u = p.usedBy {
                        Text("\(u.name) · \(u.role)").appText(.caption).foregroundStyle(.secondary)
                    } else if !p.inPool {
                        Text("Outside the pool").appText(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Badge(text: p.open ? "Open" : "Closed", tint: p.open ? Color.statusSuccess : .secondary)
                Badge(text: p.public ? "Public" : "Private", tint: p.public ? Color.statusWarning : .secondary)
                Menu {
                    Button { change("PATCH", "", ["ports": String(p.port), "open": !p.open], p.open ? "Closed." : "Opened.") } label: { Label(p.open ? "Close" : "Open", systemImage: p.open ? "lock" : "lock.open") }
                    Button { change("PATCH", "", ["ports": String(p.port), "public": !p.public], p.public ? "Now private." : "Now public.") } label: { Label(p.public ? "Make private" : "Make public", systemImage: p.public ? "eye.slash" : "globe") }
                    if p.usedBy == nil {
                        Button(role: .destructive) { change("DELETE", "/\(p.port)", nil, "Removed.") } label: { Label("Remove", systemImage: "trash") }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle").foregroundStyle(.secondary).accessibilityLabel("Port \(p.port) actions")
                }
            }
        }
    }

    private func load() async {
        do {
            let id = node.id
            let r = try await model.call { try await $0.get(NodePortsReply.self, "/api/cluster/nodes/\(id)/ports") }
            reply = r
            minText = r.pool.portMin.map(String.init) ?? minText
            maxText = r.pool.portMax.map(String.init) ?? maxText
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func setRange() {
        guard let lo = Int(minText), let hi = Int(maxText) else { return }
        change("PUT", "-range", ["min": lo, "max": hi], "Range saved.")
    }

    /// `suffix` is appended to `/ports`; the range endpoint is `/port-range`.
    private func change(_ method: String, _ suffix: String, _ body: [String: Any]?, _ done: String) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change ports on \(node.title)") else { return }
            do {
                let id = node.id
                let path = suffix == "-range" ? "/api/cluster/nodes/\(id)/port-range" : "/api/cluster/nodes/\(id)/ports\(suffix)"
                let data = try await model.call { try await $0.send(method, path, body: body) }
                if let r = try? JSONCoding.decoder.decode(NodePortsReply.self, from: data) {
                    reply = r
                    notice = r.firewallNote.map { "\(done) \($0)" } ?? done
                } else {
                    notice = done
                    await load()
                }
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// A node's extra public IP addresses.
struct NodeIPsView: View {
    @Environment(AppModel.self) private var model
    let node: ClusterNodeInfo
    @State private var ips: [NodeIPsReply.NodeIP]?
    @State private var error: String?
    @State private var busy = false
    @State private var ip = ""
    @State private var label = ""

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            SectionTitle("Add an address")
            FieldBox(icon: "network") { TextField("IP address", text: $ip).keyboardType(.numbersAndPunctuation).textInputAutocapitalization(.never).autocorrectionDisabled() }
            FieldBox(icon: "tag") { TextField("Label (optional)", text: $label) }
            Button { add() } label: { Text("Add address") }
                .buttonStyle(ActionButtonStyle()).disabled(busy || ip.trimmingCharacters(in: .whitespaces).isEmpty)
            AsyncContent(value: ips, error: nil, isEmpty: { $0.isEmpty }, emptyTitle: "No extra addresses", emptyIcon: "network", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list) { item in
                        Card {
                            HStack {
                                VStack(alignment: .leading, spacing: Spacing.xxs) {
                                    Text(item.ip).appText(.bodyMedium)
                                    if !item.label.isEmpty { Text(item.label).appText(.caption).foregroundStyle(.secondary) }
                                    if !item.apps.isEmpty {
                                        Text("Used by " + item.apps.map(\.name).joined(separator: ", ")).appText(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                if item.apps.isEmpty {
                                    Button(role: .destructive) { remove(item) } label: { Image(systemName: "trash") }
                                        .accessibilityLabel("Remove \(item.ip)")
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("IP addresses")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let id = node.id
            ips = try await model.call { try await $0.get(NodeIPsReply.self, "/api/cluster/nodes/\(id)/ips") }.ips
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func add() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Add an IP address to \(node.title)") else { return }
            do {
                let id = node.id
                let body: [String: Any] = ["ip": ip.trimmingCharacters(in: .whitespaces), "label": label]
                let data = try await model.call { try await $0.send("POST", "/api/cluster/nodes/\(id)/ips", body: body) }
                ips = try JSONCoding.decoder.decode(NodeIPsReply.self, from: data).ips
                ip = ""
                label = ""
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func remove(_ item: NodeIPsReply.NodeIP) {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Remove \(item.ip)") else { return }
            do {
                let id = node.id
                let data = try await model.call { try await $0.send("DELETE", "/api/cluster/nodes/\(id)/ips/\(item.id)") }
                ips = try JSONCoding.decoder.decode(NodeIPsReply.self, from: data).ips
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

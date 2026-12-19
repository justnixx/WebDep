import SwiftUI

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

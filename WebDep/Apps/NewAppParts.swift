import SwiftUI

/// Pieces shared by the New Website, New Service, New Game Server and New Database forms.

func slugify(_ text: String) -> String {
    let mapped = text.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "-" }
    return String(String(mapped).split(separator: "-", omittingEmptySubsequences: true).joined(separator: "-").prefix(40))
}

/// Horizontal row of chips: pick one preset.
struct ChipBar<Value: Hashable>: View {
    let options: [(label: String, value: Value)]
    @Binding var selection: Value

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Spacing.s) {
                ForEach(options.indices, id: \.self) { i in
                    let on = options[i].value == selection
                    Button { selection = options[i].value } label: {
                        Text(options[i].label).appText(.subheadMedium)
                            .padding(.horizontal, Spacing.m).frame(minHeight: 36)
                            .foregroundStyle(on ? Color.white : Color.primary)
                            .background(on ? Brand.blue : Color.surfaceCard, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
    }
}

/// Where the thing can be reached from: this server only, listed addresses, or everyone.
struct AccessPolicyRows: View {
    @Binding var mode: String
    @Binding var ips: String

    var body: some View {
        OptionRow(title: "Network access", subtitle: "If a domain is set, the web server still serves it over HTTPS. This controls direct access to the port.",
                  options: [("This server only", "local"), ("Only listed IP addresses", "allowlist"), ("Public, open to the internet", "public")], selection: $mode)
        if mode == "allowlist" {
            BentoTile(title: "Allowed IP addresses", icon: "network") {
                TextField("IP addresses or ranges, one per line", text: $ips, axis: .vertical)
                    .lineLimit(2...5).textInputAutocapitalization(.never).autocorrectionDisabled().appText(.monoFootnote)
            }
        }
    }
}

/// Optional target node. Only shown when there is more than one.
struct NodePickerRow: View {
    @Environment(AppModel.self) private var model
    @Binding var nodeID: Int
    @State private var nodes: [ClusterNodeInfo] = []

    var body: some View {
        Group {
            if nodes.count > 1 {
                OptionRow(title: "Run on", subtitle: "Which node hosts it.",
                          options: [("Default node", 0)] + nodes.filter { $0.status == "online" }.map { ($0.title, $0.id) }, selection: $nodeID)
            }
        }
        .task { nodes = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? [] }
    }
}

/// Resource limits, off by default.
struct LimitsSection: View {
    @Binding var cpu: String
    @Binding var memory: String
    @Binding var disk: String
    var backups: Binding<String>?

    var body: some View {
        SectionTitle("Limits")
        Text("Optional. Turn one on to cap it.").appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        BentoTile {
            VStack(spacing: Spacing.m) {
                LimitRow(title: "CPU", value: $cpu, unit: "% of one core", step: 10, initial: 100)
                LimitRow(title: "Memory", value: $memory, unit: " MB", step: 64, initial: 512)
                LimitRow(title: "Disk", value: $disk, unit: " MB", step: 256, initial: 2048)
                if let backups { LimitRow(title: "Backups kept", value: backups, unit: "", step: 1, initial: 5) }
            }
        }
    }
}

/// Port field with a suggestion from the panel, which knows the node's free ports.
struct PortField: View {
    @Environment(AppModel.self) private var model
    @Binding var port: String
    let base: Int
    var nodeID: Int = 0

    var body: some View {
        FieldBox(icon: "number") {
            TextField("Port", text: $port).keyboardType(.numberPad)
        }
        .task(id: "\(base)-\(nodeID)") { await suggest() }
    }

    func suggest() async {
        var query = [URLQueryItem(name: "base", value: String(base))]
        if nodeID > 0 { query.append(URLQueryItem(name: "nodeId", value: String(nodeID))) }
        struct Reply: Decodable { let port: Int }
        if let r = try? await model.call({ try await $0.get(Reply.self, "/api/ports/suggest", query: query) }) { port = String(r.port) }
    }
}

/// Repository fields with "Pick from GitHub".
struct RepoFields: View {
    @Binding var repo: String
    @Binding var branch: String
    @Binding var name: String
    @Binding var credential: Int?
    @State private var picking = false

    var body: some View {
        FieldBox(icon: "link") {
            TextField("Repository URL (empty to upload files later)", text: $repo).textInputAutocapitalization(.never).keyboardType(.URL).autocorrectionDisabled()
        }
        Button { picking = true } label: { Label("Browse GitHub repositories", systemImage: "cat") }.buttonStyle(ActionButtonStyle())
        FieldBox(icon: "arrow.triangle.branch") {
            TextField("Branch", text: $branch).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
        .sheet(isPresented: $picking) {
            GithubRepoPicker { r in
                repo = r.cloneUrl
                branch = r.defaultBranch ?? "main"
                credential = r.credentialId
                if name.trimmingCharacters(in: .whitespaces).isEmpty { name = String(r.fullName.split(separator: "/").last ?? "") }
            }
        }
    }
}

func domainList(_ text: String) -> [String] {
    text.split(whereSeparator: { $0.isNewline || $0 == "," || $0 == " " }).map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
}

/// Shared create call, behind Face ID.
@MainActor
func createProject(_ model: AppModel, _ body: [String: Any], reason: String) async throws -> Bool {
    guard await model.authenticate(reason: reason) else { return false }
    try await model.call { try await $0.send("POST", "/api/projects", body: body) }
    return true
}

func limitBody(cpu: String, memory: String, disk: String, backups: String?) -> [String: Any] {
    var b: [String: Any] = ["cpu_limit": Int(cpu) ?? 0, "memory_limit_mb": Int(memory) ?? 0, "disk_limit_mb": Int(disk) ?? 0]
    if let backups { b["backup_limit"] = Int(backups) ?? 0 }
    return b
}

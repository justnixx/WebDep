import SwiftUI

private struct ServicePreset {
    let id: String, label: String, name: String, port: Int, git: Bool, install: String, start: String
}

private let pipInstall = "pip install -r requirements.txt --break-system-packages --ignore-installed"
private let servicePresets: [ServicePreset] = [
    .init(id: "lavalink", label: "Lavalink (Java)", name: "Lavalink", port: 1112, git: false, install: "", start: "java -jar Lavalink.jar"),
    .init(id: "node-service", label: "Node.js Service", name: "Node.js Service", port: 8000, git: true, install: "npm ci", start: "node index.js"),
    .init(id: "python-service", label: "Python Service", name: "Python Service", port: 8000, git: true, install: pipInstall, start: "python3 -u main.py"),
    .init(id: "worker-py", label: "Queue Worker", name: "Queue Worker", port: 8000, git: false, install: pipInstall, start: "python3 -u worker.py"),
    .init(id: "custom", label: "Custom Daemon", name: "", port: 8000, git: false, install: "", start: ""),
]

/// New Service (a backend daemon), with the same fields as the website's dialog.
struct NewServiceView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    @State private var preset = "lavalink"
    @State private var name = "Lavalink"
    @State private var fromGit = false
    @State private var repo = ""
    @State private var branch = "main"
    @State private var credential: Int?
    @State private var port = ""
    @State private var domain = ""
    @State private var install = ""
    @State private var start = "java -jar Lavalink.jar"
    @State private var nodeID = 0
    @State private var access = "local"
    @State private var ips = ""
    @State private var cpu = "0"
    @State private var memory = "0"
    @State private var disk = "0"
    @State private var backups = "0"
    @State private var error: String?
    @State private var busy = false

    private var current: ServicePreset { servicePresets.first { $0.id == preset } ?? servicePresets[0] }

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                ChipBar(options: servicePresets.map { ($0.label, $0.id) }, selection: $preset)
                FieldBox(icon: "textformat") { TextField("Service name", text: $name).accessibilityIdentifier("app.name") }
                OptionRow(title: "Source", options: [("Upload files later", false), ("Git repository", true)], selection: $fromGit)
                if fromGit { RepoFields(repo: $repo, branch: $branch, name: $name, credential: $credential) }
                else { Text("You can upload the files from the Files page after creating it.").appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
                PortField(port: $port, base: current.port, nodeID: nodeID)
                FieldBox(icon: "globe") {
                    TextField("Domain (optional)", text: $domain).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                }
                SectionTitle("Commands")
                FieldBox(icon: "square.and.arrow.down") { TextField("Install command", text: $install).commandStyle() }
                FieldBox(icon: "play") { TextField("Start command", text: $start).commandStyle() }
                NodePickerRow(nodeID: $nodeID)
                AccessPolicyRows(mode: $access, ips: $ips)
                LimitsSection(cpu: $cpu, memory: $memory, disk: $disk, backups: $backups)
                Button { create() } label: { Text(busy ? "Creating…" : "Create service") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || start.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("app.save")
            }
            .navigationTitle("New service")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onChange(of: preset) { _, _ in
                let c = current
                if c.id == "custom" { if servicePresets.contains(where: { $0.name == name }) { name = "" } } else { name = c.name }
                fromGit = c.git
                install = c.install
                start = c.start
            }
        }
        .presentationDetents([.large])
    }

    private func create() {
        busy = true
        error = nil
        let slug = slugify(name)
        let lower = start.lowercased()
        let type = lower.contains("lavalink") || lower.contains(".jar") ? "lavalink" : (lower.contains("python") || lower.contains(".py") ? "python" : (lower.contains("node") || lower.contains(".js") ? "node" : "custom"))
        let manual = !fromGit || repo.trimmingCharacters(in: .whitespaces).isEmpty
        var body: [String: Any] = [
            "name": name.trimmingCharacters(in: .whitespaces), "slug": slug,
            "repo_url": manual ? "local" : repo.trimmingCharacters(in: .whitespaces), "branch": manual ? "local" : (branch.isEmpty ? "main" : branch),
            "project_kind": "service", "project_type": type, "deploy_method": "managed", "deploy_dir": "./data/services/\(slug)",
            "install_cmd": install, "build_cmd": "", "start_cmd": start, "health_url": "", "port": Int(port) ?? 0,
            "domains": domain.trimmingCharacters(in: .whitespaces).isEmpty ? [] : [domain.trimmingCharacters(in: .whitespaces).lowercased()],
            "access_mode": access, "allowed_ips": ips.trimmingCharacters(in: .whitespacesAndNewlines), "auto_deploy": false,
            "git_credential_id": (manual ? nil : credential) as Any? ?? NSNull(),
        ]
        if nodeID > 0 { body["node_id"] = nodeID }
        body.merge(limitBody(cpu: cpu, memory: memory, disk: disk, backups: backups)) { $1 }
        let payload = body
        Task {
            defer { busy = false }
            do {
                if try await createProject(model, payload, reason: "Create a service") { await onCreated(); dismiss() }
            } catch {
                self.error = describe(error)
            }
        }
    }
}

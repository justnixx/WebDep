import SwiftUI

private struct WebPreset {
    let id: String, label: String, port: Int, install: String, build: String, start: String
}

private let webPresets: [WebPreset] = [
    .init(id: "node", label: "Node.js", port: 3000, install: "npm ci", build: "", start: "node server.js"),
    .init(id: "express", label: "Express", port: 3000, install: "npm ci", build: "", start: "node app.js"),
    .init(id: "nextjs", label: "Next.js", port: 3000, install: "npm ci", build: "npm run build", start: "npm run start -- -p {{PORT}}"),
    .init(id: "vite", label: "Vite / React", port: 4173, install: "npm ci", build: "npm run build", start: "npx vite preview --port {{PORT}} --host 127.0.0.1"),
    .init(id: "python", label: "Python", port: 8000, install: "pip install -r requirements.txt --break-system-packages --ignore-installed", build: "", start: "python3 -m uvicorn main:app --host 127.0.0.1 --port {{PORT}}"),
    .init(id: "java", label: "Java", port: 8080, install: "mvn clean package -DskipTests", build: "", start: "java -jar target/*.jar --server.port={{PORT}}"),
    .init(id: "custom", label: "Custom", port: 5000, install: "", build: "", start: ""),
]

/// New Website, with the same fields as the website's dialog.
struct NewWebsiteView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    @State private var preset = "node"
    @State private var name = ""
    @State private var port = ""
    @State private var branch = "main"
    @State private var repo = ""
    @State private var credential: Int?
    @State private var domains = ""
    @State private var install = "npm ci"
    @State private var build = ""
    @State private var start = "node server.js"
    @State private var nodeID = 0
    @State private var access = "local"
    @State private var ips = ""
    @State private var cpu = "0"
    @State private var memory = "0"
    @State private var disk = "0"
    @State private var backups = "0"
    @State private var error: String?
    @State private var busy = false

    private var current: WebPreset { webPresets.first { $0.id == preset } ?? webPresets[0] }

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                ChipBar(options: webPresets.map { ($0.label, $0.id) }, selection: $preset)
                FieldBox(icon: "textformat") { TextField("Website name", text: $name).accessibilityIdentifier("app.name") }
                PortField(port: $port, base: current.port, nodeID: nodeID)
                RepoFields(repo: $repo, branch: $branch, name: $name, credential: $credential)
                FieldBox(icon: "globe") {
                    TextField("Custom domains, comma separated (optional)", text: $domains, axis: .vertical)
                        .lineLimit(1...3).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                }
                SectionTitle("Commands")
                FieldBox(icon: "square.and.arrow.down") { TextField("Install command", text: $install).commandStyle() }
                FieldBox(icon: "hammer") { TextField("Build command", text: $build).commandStyle() }
                FieldBox(icon: "play") { TextField("Start command", text: $start).commandStyle() }
                NodePickerRow(nodeID: $nodeID)
                AccessPolicyRows(mode: $access, ips: $ips)
                LimitsSection(cpu: $cpu, memory: $memory, disk: $disk, backups: $backups)
                Button { create() } label: { Text(busy ? "Creating…" : "Create website") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("app.save")
            }
            .navigationTitle("New website")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .onChange(of: preset) { _, _ in
                install = current.install
                build = current.build
                start = current.start
            }
        }
        .presentationDetents([.large])
    }

    private func create() {
        busy = true
        error = nil
        let slug = slugify(name)
        var body: [String: Any] = [
            "name": name.trimmingCharacters(in: .whitespaces), "slug": slug, "project_type": preset,
            "repo_url": repo.trimmingCharacters(in: .whitespaces).isEmpty ? "local" : repo.trimmingCharacters(in: .whitespaces),
            "branch": branch.isEmpty ? "main" : branch, "domains": domainList(domains),
            "port": Int(port) ?? 0, "access_mode": access, "allowed_ips": ips.trimmingCharacters(in: .whitespacesAndNewlines),
            "deploy_dir": "./data/sites/\(slug)", "deploy_method": "managed",
            "health_url": preset == "custom" ? "" : "http://127.0.0.1:{{PORT}}/",
            "install_cmd": install, "build_cmd": build, "start_cmd": start.isEmpty ? "node server.js" : start,
            "auto_deploy": false, "auto_backup": true, "project_kind": "website",
            "git_credential_id": credential as Any? ?? NSNull(),
        ]
        if nodeID > 0 { body["node_id"] = nodeID }
        body.merge(limitBody(cpu: cpu, memory: memory, disk: disk, backups: backups)) { $1 }
        let payload = body
        Task {
            defer { busy = false }
            do {
                if try await createProject(model, payload, reason: "Create a website") { await onCreated(); dismiss() }
            } catch {
                self.error = describe(error)
            }
        }
    }
}

extension View {
    func commandStyle() -> some View { textInputAutocapitalization(.never).autocorrectionDisabled().appText(.monoFootnote) }
}

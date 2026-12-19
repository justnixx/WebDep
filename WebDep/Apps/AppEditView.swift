import SwiftUI

/// Creates an app, or edits one. Editing loads the whole record, changes the fields shown here and
/// sends it back whole, so settings this screen doesn't show are never reset.
struct AppEditView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// nil creates a new app.
    var projectID: Int?
    /// When creating from a category, the kind is already decided.
    var initialKind: Kind?
    var onSaved: () async -> Void = {}

    @State private var record: [String: Any] = [:]
    @State private var name = ""
    @State private var repoURL = ""
    @State private var branch = "main"
    @State private var kind = "website"
    @State private var type = "node"
    @State private var installCmd = ""
    @State private var buildCmd = ""
    @State private var startCmd = ""
    @State private var healthURL = ""
    @State private var domains = ""
    @State private var autoDeploy = false
    @State private var loaded = false
    @State private var error: String?
    @State private var busy = false
    @State private var picking = false

    private static let types = ["node", "python", "static", "php", "go", "rust", "java", "ruby", "docker"]

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                FieldBox(icon: "textformat") {
                    TextField("Name", text: $name).accessibilityIdentifier("app.name")
                }
                if projectID == nil && initialKind == nil {
                    Card {
                        Picker("Kind", selection: $kind) {
                            Text("Website").tag("website")
                            Text("Service").tag("service")
                        }
                        .pickerStyle(.segmented)
                    }
                }
                FieldBox(icon: "link") {
                    TextField("Repository URL", text: $repoURL).textInputAutocapitalization(.never).keyboardType(.URL).autocorrectionDisabled()
                        .accessibilityIdentifier("app.repo")
                }
                Button { picking = true } label: { Label("Pick from GitHub", systemImage: "cat") }
                    .buttonStyle(ActionButtonStyle())
                FieldBox(icon: "arrow.triangle.branch") {
                    TextField("Branch", text: $branch).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Card {
                    HStack {
                        Text("Type").appText(.subhead)
                        Spacer()
                        Picker("Type", selection: $type) {
                            ForEach(Self.types + (Self.types.contains(type) ? [] : [type]), id: \.self) { Text($0).tag($0) }
                        }
                        .labelsHidden()
                    }
                }
                SectionTitle("Commands")
                FieldBox(icon: "square.and.arrow.down") { TextField("Install command", text: $installCmd).commandField() }
                FieldBox(icon: "hammer") { TextField("Build command", text: $buildCmd).commandField() }
                FieldBox(icon: "play") { TextField("Start command", text: $startCmd).commandField() }
                FieldBox(icon: "heart.text.square") { TextField("Health check URL path", text: $healthURL).commandField() }
                SectionTitle("Domains")
                FieldBox(icon: "globe") {
                    TextField("One domain per line", text: $domains, axis: .vertical)
                        .lineLimit(1...5).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                }
                Card { Toggle("Deploy when the repository changes", isOn: $autoDeploy).tint(Brand.blue) }
                Button { save() } label: { Text(busy ? "Saving…" : (projectID == nil ? "Create app" : "Save changes")) }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(busy || !loaded || name.trimmingCharacters(in: .whitespaces).isEmpty || repoURL.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("app.save")
                if projectID == nil {
                    Text("After creating, open the app and tap Deploy latest. Private repositories need a git connection, set up under Admin.")
                        .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .navigationTitle(projectID == nil ? "New \(initialKind?.singular.lowercased() ?? "app")" : "Edit app")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .task { await load() }
            .sheet(isPresented: $picking) {
                GithubRepoPicker { repo in
                    repoURL = repo.cloneUrl
                    branch = repo.defaultBranch ?? "main"
                    if name.trimmingCharacters(in: .whitespaces).isEmpty { name = String(repo.fullName.split(separator: "/").last ?? "") }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func load() async {
        guard let id = projectID else {
            switch initialKind {
            case .website: kind = "website"
            case .service: kind = "service"
            case .game: kind = "service"; type = "game"
            default: break
            }
            loaded = true
            return
        }
        do {
            let r = try await model.call { try await $0.getObject("/api/projects/\(id)") }
            record = r
            name = r["name"] as? String ?? ""
            repoURL = r["repo_url"] as? String ?? ""
            branch = r["branch"] as? String ?? "main"
            type = r["project_type"] as? String ?? "node"
            installCmd = r["install_cmd"] as? String ?? ""
            buildCmd = r["build_cmd"] as? String ?? ""
            startCmd = r["start_cmd"] as? String ?? ""
            healthURL = r["health_url"] as? String ?? ""
            domains = (r["domains"] as? [String] ?? []).joined(separator: "\n")
            autoDeploy = (r["auto_deploy"] as? Bool) ?? ((r["auto_deploy"] as? Int ?? 0) != 0)
            loaded = true
        } catch {
            self.error = describe(error)
        }
    }

    private func slug(_ s: String) -> String {
        let lowered = s.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "-" }
        return String(lowered).split(separator: "-", omittingEmptySubsequences: true).joined(separator: "-")
    }

    private func save() {
        busy = true
        error = nil
        var body = record
        body["name"] = name.trimmingCharacters(in: .whitespaces)
        body["repo_url"] = repoURL.trimmingCharacters(in: .whitespaces)
        body["branch"] = branch.trimmingCharacters(in: .whitespaces).isEmpty ? "main" : branch.trimmingCharacters(in: .whitespaces)
        body["project_type"] = type
        body["install_cmd"] = installCmd
        body["build_cmd"] = buildCmd
        body["start_cmd"] = startCmd
        body["health_url"] = healthURL
        body["auto_deploy"] = autoDeploy
        body["domains"] = domains.split(whereSeparator: { $0.isNewline || $0 == "," })
            .map { $0.trimmingCharacters(in: .whitespaces).lowercased() }.filter { !$0.isEmpty }
        if projectID == nil {
            body["slug"] = slug(name)
            body["project_kind"] = kind
        }
        let payload = body
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: projectID == nil ? "Create an app" : "Save app settings") else { return }
            do {
                if let id = projectID {
                    try await model.call { try await $0.send("PUT", "/api/projects/\(id)", body: payload) }
                } else {
                    try await model.call { try await $0.send("POST", "/api/projects", body: payload) }
                }
                await onSaved()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

private extension View {
    func commandField() -> some View {
        self.textInputAutocapitalization(.never).autocorrectionDisabled().appText(.monoFootnote)
    }
}

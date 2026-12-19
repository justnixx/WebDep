import SwiftUI

struct CommitsView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    @State private var commits: [CommitItem]?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            HStack(spacing: Spacing.s + 2) {
                Button { run("check", "Checked for new commits.") } label: { Label("Check", systemImage: "arrow.triangle.2.circlepath") }
                    .buttonStyle(ActionButtonStyle())
                Button { run("fetch", "Fetched the latest commits.") } label: { Label("Fetch", systemImage: "arrow.down.circle") }
                    .buttonStyle(ActionButtonStyle())
            }
            .disabled(busy)
            AsyncContent(value: commits, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No commits", emptyIcon: "arrow.triangle.branch", emptyMessage: "Fetch to load the repository history.", retry: { await load() }) { commits in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(commits) { c in
                        Card {
                            VStack(alignment: .leading, spacing: Spacing.xs) {
                                HStack {
                                    Text(c.shortSha).appText(.monoStrong)
                                    if c.live { StatusPill(text: "Live", state: .good) }
                                    else if c.deployedBefore { Badge(text: "Deployed before", tint: .gray) }
                                    Spacer()
                                    Text(epochDate(c.date).formatted(date: .abbreviated, time: .omitted)).appText(.micro).foregroundStyle(.secondary)
                                }
                                Text(c.message).appText(.footnote).lineLimit(3)
                                Text(c.author).appText(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Commits")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func run(_ path: String, _ done: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/\(path)") }
                notice = done
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func load() async {
        do {
            let id = projectID
            commits = try await model.call { try await $0.get([CommitItem].self, "/api/projects/\(id)/commits") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

/// Sends a line to the running app's console, like typing into its terminal.
struct ConsoleView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    @State private var command = ""
    @State private var sent: [String] = []
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Screen {
            Text("Each line goes to the app's standard input. Watch the answer in Logs. At most a few commands per few seconds are allowed.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            FieldBox(icon: "terminal") {
                TextField("Command", text: $command).textInputAutocapitalization(.never).autocorrectionDisabled().appText(.mono)
                    .onSubmit { send() }
                    .accessibilityIdentifier("console.command")
            }
            Button { send() } label: { Label("Send", systemImage: "paperplane.fill") }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || command.trimmingCharacters(in: .whitespaces).isEmpty)
            if let error { ErrorBanner(text: error) }
            if !sent.isEmpty {
                SectionTitle("Sent")
                Card {
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        ForEach(Array(sent.enumerated()), id: \.offset) { _, line in
                            Text("> \(line)").appText(.monoSmall).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
        }
        .navigationTitle("Console")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func send() {
        let line = command.trimmingCharacters(in: .whitespaces)
        guard !line.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Send a console command") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/console", body: ["command": line]) }
                sent.append(line)
                command = ""
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// Deploy key, webhook details and the GitHub token linked to the app.
struct GitAccessView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let slug: String?
    @State private var publicKey: String?
    @State private var secret: String?
    @State private var error: String?
    @State private var busy = false
    @State private var credentials: [GitCredential] = []
    @State private var linked: String?

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            SectionTitle("GitHub token")
            Card {
                HStack {
                    Text(linked.map { "Linked: \($0)" } ?? "No token linked").appText(.subhead)
                    Spacer()
                    Menu {
                        ForEach(credentials) { c in Button(c.label.isEmpty ? c.githubLogin : c.label) { link(c.id) } }
                        Button("Unlink", role: .destructive) { link(nil) }
                    } label: { Text("Change").appText(.subheadStrong) }
                }
            }
            Text("Link one of your git connections so the panel can pull a private repository. Add connections under Admin.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            SectionTitle("Deploy key")
            Text("Add this public key as a read-only deploy key on the repository so the panel can pull a private repository.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            if let publicKey {
                Card { Text(publicKey).appText(.monoSmall).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
            }
            Button { loadKey() } label: { Label(publicKey == nil ? "Show deploy key" : "Refresh", systemImage: "key") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)

            SectionTitle("GitHub webhook")
            Card {
                VStack(spacing: Spacing.s + 2) {
                    InfoRow(label: "Payload URL", value: webhookURL)
                    InfoRow(label: "Content type", value: "application/json")
                    InfoRow(label: "Events", value: "Push")
                    if let secret { InfoRow(label: "Secret", value: secret) }
                }
            }
            Button(role: .destructive) { rotate() } label: { Label("Create a new webhook secret", systemImage: "arrow.triangle.2.circlepath") }
                .buttonStyle(ActionButtonStyle(tint: .orange)).disabled(busy)
            Text("A new secret replaces the old one. Update it on GitHub, or pushes stop deploying. The secret is shown once, here, after Face ID.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
        .navigationTitle("Git and webhook")
        .navigationBarTitleDisplayMode(.inline)
        .task {
            credentials = (try? await model.call { try await $0.get([GitCredential].self, "/api/git-credentials") }) ?? []
            await refreshLink()
        }
    }

    private func refreshLink() async {
        let id = projectID
        if let v = try? await model.call({ try await $0.get(JSONValue.self, "/api/projects/\(id)/git-access") }), case .object(let o) = v {
            linked = (o["linked"]?.text == "Yes") ? (o["label"]?.text ?? "a token") : nil
        }
    }

    private func link(_ credentialID: Int?) {
        Task {
            guard await model.authenticate(reason: "Change the linked GitHub token") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("PUT", "/api/projects/\(id)/git-access", body: ["credentialId": credentialID as Any? ?? NSNull()]) }
                await refreshLink()
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private var webhookURL: String {
        let host = model.serverURL?.absoluteString ?? ""
        return "\(host)/api/webhooks/github/\(slug ?? "your-app")"
    }

    private func loadKey() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Show the deploy key") else { return }
            do {
                let id = projectID
                publicKey = try await model.call { try await $0.postDecoded(DeployKeyReply.self, "/api/projects/\(id)/deploy-key", body: [:]) }.publicKey
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func rotate() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Create a new webhook secret") else { return }
            do {
                let id = projectID
                let reply = try await model.call { try await $0.get(JSONValue.self, "/api/projects/\(id)/webhook-secret/rotate", method: "POST") }
                if case .object(let o) = reply, let s = o["secret"] ?? o["webhook_secret"] ?? o["webhookSecret"] { secret = s.text }
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

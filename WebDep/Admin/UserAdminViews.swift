import SwiftUI
import UIKit

/// Edit a person's profile, role and password, and make a one-time password reset link.
struct UserEditSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let user: PanelUser
    var onSaved: () async -> Void

    @State private var displayName: String
    @State private var email: String
    @State private var role: String
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    init(user: PanelUser, onSaved: @escaping () async -> Void) {
        self.user = user
        self.onSaved = onSaved
        _displayName = State(initialValue: user.displayName ?? "")
        _email = State(initialValue: user.email ?? "")
        _role = State(initialValue: user.admin ? "admin" : "user")
    }

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "person.text.rectangle") { TextField("Display name", text: $displayName) }
                FieldBox(icon: "envelope") { TextField("Email", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress).autocorrectionDisabled() }
                if !(user.isMainAdmin ?? false) {
                    Card {
                        Picker("Role", selection: $role) {
                            Text("User").tag("user")
                            Text("Admin").tag("admin")
                        }
                        .pickerStyle(.segmented)
                    }
                }
                FieldBox(icon: "lock") { SecureField("New password (leave empty to keep)", text: $password) }
                Text("Changing the password signs the person out everywhere. Per-app permissions are set on each app, under Who can access.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                if let error { ErrorBanner(text: error) }
                Button { save() } label: { Text(busy ? "Saving…" : "Save") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy)
            }
            .navigationTitle("Edit \(user.username)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Edit \(user.username)") else { return }
            var body: [String: Any] = ["displayName": displayName, "email": email]
            if !(user.isMainAdmin ?? false) { body["role"] = role }
            if !password.isEmpty { body["password"] = password }
            do {
                let id = user.id
                try await model.call { try await $0.send("PUT", "/api/users/\(id)", body: body) }
                password = ""
                await onSaved()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct ResetLinkView: View {
    @Environment(AppModel.self) private var model
    let user: PanelUser
    @State private var link: String?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Screen {
            Text("Make a link that lets \(user.username) choose a new password. It works once for 24 hours and replaces any earlier link.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            if let error { ErrorBanner(text: error) }
            if let link, let url = URL(string: link) {
                Card { Text(link).appText(.monoSmall).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                ShareLink(item: url) { Label("Share link", systemImage: "square.and.arrow.up").frame(maxWidth: .infinity, minHeight: 44) }
                    .appText(.subheadStrong).foregroundStyle(Brand.blue)
                    .background(Brand.blue.opacity(0.13), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
            }
            Button { make() } label: { Text(link == nil ? "Create link" : "Create a new link") }
                .buttonStyle(BrandButtonStyle()).disabled(busy)
        }
        .navigationTitle("Reset link")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func make() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Create a password reset link") else { return }
            do {
                let id = user.id
                let reply = try await model.call { try await $0.get(JSONValue.self, "/api/users/\(id)/reset-link", method: "POST") }
                if case .object(let o) = reply, let token = o["token"]?.text, let host = model.serverURL {
                    var comps = URLComponents(url: host, resolvingAgainstBaseURL: false)
                    comps?.queryItems = [URLQueryItem(name: "reset", value: token)]
                    link = comps?.url?.absoluteString
                }
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

/// People who asked for an account and are waiting for a decision.
struct RequestsView: View {
    @Environment(AppModel.self) private var model
    @State private var items: [AccountRequest]?
    @State private var error: String?
    @State private var showAll = false

    var body: some View {
        Screen {
            ToggleRow(title: "Show past requests", subtitle: "Also list the ones already approved or rejected.", isOn: $showAll)
            AsyncContent(value: items, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No requests", emptyIcon: "person.badge.clock", emptyMessage: "People who ask for an account appear here.", retry: { await load() }) { items in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(items) { r in
                        Card {
                            VStack(alignment: .leading, spacing: Spacing.s) {
                                HStack {
                                    Text(r.displayName.isEmpty ? r.username : r.displayName).appText(.bodyMedium)
                                    Spacer()
                                    StatusPill(text: r.status.capitalized, state: r.pending ? .warn : (r.status == "approved" ? .good : .idle))
                                }
                                Text("\(r.username) · \(r.email)").appText(.caption).foregroundStyle(.secondary)
                                if let reason = r.reason, !reason.isEmpty { Text(reason).appText(.footnote) }
                                if r.pending {
                                    HStack(spacing: Spacing.s + 2) {
                                        Button { act(r, "approve") } label: { Label("Approve", systemImage: "checkmark") }.buttonStyle(ActionButtonStyle(tint: .green))
                                        Button { act(r, "reject") } label: { Label("Reject", systemImage: "xmark") }.buttonStyle(ActionButtonStyle(tint: .red))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Account requests")
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: showAll) { _, _ in Task { await load() } }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let q = showAll ? [URLQueryItem(name: "status", value: "all")] : []
            items = try await model.call { try await $0.get([AccountRequest].self, "/api/requests", query: q) }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func act(_ r: AccountRequest, _ verb: String) {
        Task {
            guard await model.authenticate(reason: "\(verb.capitalized) \(r.username)") else { return }
            do {
                let id = r.id
                try await model.call { try await $0.send("POST", "/api/requests/\(id)/\(verb)", body: verb == "reject" ? ["reason": ""] : nil) }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

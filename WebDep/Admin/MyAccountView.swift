import SwiftUI

/// The signed-in person: profile, password, two-factor and their own sessions.
struct MyAccountView: View {
    @Environment(AppModel.self) private var model
    @State private var me: MeReply?
    @State private var displayName = ""
    @State private var email = ""
    @State private var error: String?
    @State private var notice: String?
    @State private var changingPassword = false
    @State private var busy = false

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            AsyncContent(value: me, error: error, retry: { await load() }) { me in
                VStack(spacing: Spacing.l) {
                    Card {
                        VStack(spacing: Spacing.s + 2) {
                            InfoRow(label: "Username", value: me.user.username)
                            InfoRow(label: "Role", value: me.user.admin ? "Admin" : "User")
                            InfoRow(label: "Two-factor", value: me.user.totpEnabled == true ? "On" : "Off")
                        }
                    }
                    FieldBox(icon: "person.text.rectangle") { TextField("Display name", text: $displayName) }
                    FieldBox(icon: "envelope") {
                        TextField("Email", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress).autocorrectionDisabled()
                    }
                    Button { save() } label: { Text("Save profile") }
                        .buttonStyle(BrandButtonStyle()).disabled(busy)
                    VStack(spacing: Spacing.s + 2) {
                        NavigationLink { TwoFactorView(enabled: me.user.totpEnabled == true) { await load() } } label: {
                            LinkRow(icon: "lock.shield", title: "Two-factor sign-in", subtitle: me.user.totpEnabled == true ? "On" : "Off")
                        }
                        NavigationLink { MySessionsView() } label: { LinkRow(icon: "laptopcomputer.and.iphone", title: "My sessions") }
                        Button { changingPassword = true } label: { LinkRow(icon: "key", title: "Change password") }
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .navigationTitle("My account")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(isPresented: $changingPassword) { ChangePasswordSheet() }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let r = try await model.call { try await $0.get(MeReply.self, "/api/auth/me") }
            me = r
            displayName = r.user.displayName ?? ""
            email = r.user.email ?? ""
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func save() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let (n, e) = (displayName, email)
                try await model.call { try await $0.send("PATCH", "/api/auth/profile", body: ["displayName": n, "email": e]) }
                notice = "Profile saved."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct ChangePasswordSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var current = ""
    @State private var next = ""
    @State private var code = ""
    @State private var revoke = true
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "lock") { SecureField("Current password", text: $current) }
                FieldBox(icon: "lock.rotation") { SecureField("New password", text: $next) }
                FieldBox(icon: "number") {
                    TextField("Two-factor code (if on)", text: $code).keyboardType(.numberPad)
                }
                Card { Toggle("Sign out my other sessions", isOn: $revoke).tint(Brand.blue) }
                if let error { ErrorBanner(text: error) }
                Button { change() } label: { Text(busy ? "Saving…" : "Change password") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || current.isEmpty || next.isEmpty)
            }
            .navigationTitle("Change password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    private func change() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change your password") else { return }
            var body: [String: Any] = ["current": current, "next": next, "revokeOtherSessions": revoke]
            if !code.isEmpty { body["totpCode"] = code }
            do {
                try await model.call { try await $0.send("POST", "/api/auth/password", body: body) }
                current = ""; next = ""
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct MySessionsView: View {
    @Environment(AppModel.self) private var model
    @State private var list: MySessionList?
    @State private var error: String?
    @State private var notice: String?

    var body: some View {
        Screen {
            if let notice { NoticeBanner(text: notice) }
            AsyncContent(value: list, error: error, isEmpty: { $0.sessions.isEmpty }, emptyTitle: "No sessions", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list.sessions) { s in
                        Card {
                            HStack(spacing: Spacing.m) {
                                IconTile(systemName: s.device ? "iphone" : "desktopcomputer", tint: s.device ? Brand.cyan : Brand.blue)
                                VStack(alignment: .leading, spacing: Spacing.xxs) {
                                    HStack {
                                        Text(s.userAgent.isEmpty ? (s.device ? "Mobile app" : "Browser") : s.userAgent).appText(.subheadMedium).lineLimit(1)
                                        if s.ref == list.current { StatusPill(text: "This device", state: .good) }
                                    }
                                    Text("\(s.ip) · active \(epochDate(s.lastActiveAt).formatted(.relative(presentation: .named)))")
                                        .appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }
                                Spacer()
                                if s.ref != list.current {
                                    Button { revoke(s) } label: { Image(systemName: "xmark.circle.fill") }
                                        .foregroundStyle(.secondary).accessibilityLabel("Sign out this session")
                                }
                            }
                        }
                    }
                    if list.sessions.count > 1 {
                        Button(role: .destructive) { revokeOthers() } label: { Label("Sign out all other sessions", systemImage: "rectangle.portrait.and.arrow.right") }
                            .buttonStyle(ActionButtonStyle(tint: .orange))
                    }
                }
            }
        }
        .navigationTitle("My sessions")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            list = try await model.call { try await $0.get(MySessionList.self, "/api/auth/sessions") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func revoke(_ s: UserSession) {
        Task {
            guard await model.authenticate(reason: "Sign out a session") else { return }
            do {
                let ref = s.ref
                try await model.call { try await $0.send("DELETE", "/api/auth/sessions/\(ref)") }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func revokeOthers() {
        Task {
            guard await model.authenticate(reason: "Sign out all other sessions") else { return }
            do {
                try await model.call { try await $0.send("POST", "/api/auth/sessions/revoke-others") }
                notice = "Signed out everywhere else."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

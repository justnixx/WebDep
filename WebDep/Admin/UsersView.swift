import SwiftUI

struct UsersView: View {
    @Environment(AppModel.self) private var model
    @State private var users: [PanelUser]?
    @State private var error: String?
    @State private var creating = false

    var body: some View {
        Screen {
            AsyncContent(value: users, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No users", emptyIcon: "person.2", emptyMessage: "Accounts you create appear here.", retry: { await load() }) { users in
                VStack(spacing: 10) {
                    ForEach(users) { user in
                        NavigationLink(value: user.id) {
                            Card {
                                HStack(spacing: 12) {
                                    IconTile(
                                        systemName: user.admin ? "person.badge.key.fill" : "person.fill",
                                        tint: user.disabled ? .gray : (user.admin ? .orange : Brand.blue))
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(user.name).appText(.bodyStrong)
                                        if user.name != user.username { Text(user.username).appText(.caption).foregroundStyle(.secondary) }
                                    }
                                    Spacer()
                                    VStack(alignment: .trailing, spacing: 4) {
                                        if user.disabled { StatusPill(text: "Disabled", state: .bad) } else if user.admin { Badge(text: "Admin", tint: .orange) }
                                        if user.totpEnabled == true { Badge(text: "2FA", tint: Color.statusSuccess) }
                                    }
                                }
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .navigationTitle("Users")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { creating = true } label: { Image(systemName: "person.badge.plus") }
                    .accessibilityLabel("New user")
                    .accessibilityIdentifier("users.new")
            }
        }
        .sheet(isPresented: $creating) { UserCreateSheet { await load() } }
        .navigationDestination(for: Int.self) { id in
            if let user = users?.first(where: { $0.id == id }) { UserDetailView(user: user) }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            users = try await model.call { try await $0.get([PanelUser].self, "/api/users") }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

struct UserDetailView: View {
    enum Action: Identifiable {
        case signOutAll, reset2FA
        var id: Int { self == .signOutAll ? 0 : 1 }
    }

    @Environment(AppModel.self) private var model
    let user: PanelUser
    @State private var sessions: [UserSession]?
    @State private var error: String?
    @State private var notice: String?
    @State private var pending: Action?
    @State private var disabled: Bool
    @State private var confirmDelete = false
    @State private var editing = false
    @State private var typedName = ""
    @Environment(\.dismiss) private var dismiss

    init(user: PanelUser) {
        self.user = user
        _disabled = State(initialValue: user.disabled)
    }

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            Card {
                VStack(spacing: 10) {
                    InfoRow(label: "Username", value: user.username)
                    if let email = user.email, !email.isEmpty { InfoRow(label: "Email", value: email) }
                    InfoRow(label: "Role", value: user.admin ? "Admin" : "User")
                    InfoRow(label: "Two-factor", value: user.totpEnabled == true ? "On" : "Off")
                    if let last = user.lastLoginAt, last > 0 {
                        InfoRow(label: "Last sign-in", value: epochDate(last).formatted(date: .abbreviated, time: .shortened))
                    }
                }
            }

            SectionTitle("Sessions")
            if let sessions, !sessions.isEmpty {
                VStack(spacing: 10) {
                    ForEach(sessions) { s in
                        Card {
                            HStack(spacing: 12) {
                                IconTile(systemName: s.device ? "iphone" : "desktopcomputer", tint: s.device ? Brand.cyan : Brand.blue)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(label(for: s)).appText(.subheadMedium).lineLimit(1)
                                    Text("\(s.ip) · active \(epochDate(s.lastActiveAt).formatted(.relative(presentation: .named)))")
                                        .appText(.caption).foregroundStyle(.secondary).lineLimit(1)
                                }
                                Spacer()
                                Button {
                                    revoke(s)
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                }
                                .foregroundStyle(.secondary)
                                .accessibilityLabel("Sign out this session")
                            }
                        }
                    }
                }
            } else if sessions != nil {
                Card { Text("No active sessions.").foregroundStyle(.secondary) }
            }

            VStack(spacing: 10) {
                Button {
                    pending = .signOutAll
                } label: {
                    Label("Sign out everywhere", systemImage: "rectangle.portrait.and.arrow.right")
                }
                .buttonStyle(ActionButtonStyle(tint: .orange))
                if user.totpEnabled == true {
                    Button {
                        pending = .reset2FA
                    } label: {
                        Label("Reset two-factor", systemImage: "lock.rotation")
                    }
                    .buttonStyle(ActionButtonStyle(tint: .red))
                }
                Button { editing = true } label: { Label("Edit account", systemImage: "pencil") }
                    .buttonStyle(ActionButtonStyle())
                if !(user.isMainAdmin ?? false) {
                    NavigationLink { ResetLinkView(user: user) } label: {
                        Label("Password reset link", systemImage: "link.badge.plus").appText(.subheadStrong).foregroundStyle(Brand.blue)
                            .frame(maxWidth: .infinity, minHeight: 44)
                            .background(Brand.blue.opacity(0.13), in: RoundedRectangle(cornerRadius: Radius.m, style: .continuous))
                    }
                    Button { toggleDisabled() } label: {
                        Label(disabled ? "Enable account" : "Disable account", systemImage: disabled ? "person.crop.circle.badge.checkmark" : "person.crop.circle.badge.xmark")
                    }
                    .buttonStyle(ActionButtonStyle(tint: disabled ? Brand.blue : .orange))
                    Button(role: .destructive) { confirmDelete = true } label: {
                        Label("Delete user", systemImage: "trash")
                    }
                    .buttonStyle(ActionButtonStyle(tint: .red))
                }
            }
        }
        .appAlert("Delete \(user.username)?", isPresented: $confirmDelete) {
            TextField("Type the username", text: $typedName).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Delete", role: .destructive) { deleteUser() }
            Button("Cancel", role: .cancel) { typedName = "" }
        } message: {
            Text("This removes the account and signs it out everywhere. Type \"\(user.username)\" to confirm.")
        }
        .sheet(isPresented: $editing) { UserEditSheet(user: user) { await load() } }
        .navigationTitle(user.name)
        .navigationBarTitleDisplayMode(.inline)
        .confirmAlert(
            pending == .reset2FA ? "Reset two-factor for \(user.username)?" : "Sign \(user.username) out everywhere?",
            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
            titleVisibility: .visible
        ) {
            if let action = pending {
                Button(action == .reset2FA ? "Reset two-factor" : "Sign out everywhere", role: .destructive) { run(action) }
            }
        }
        .refreshable { await load() }
        .task { await load() }
    }

    private func label(for s: UserSession) -> String {
        if s.device { return s.userAgent.isEmpty ? "Mobile app" : s.userAgent }
        return s.userAgent.isEmpty ? "Browser" : s.userAgent
    }

    private func load() async {
        do {
            let id = user.id
            sessions = try await model.call { try await $0.get(UserSessionList.self, "/api/users/\(id)/sessions") }.sessions
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func revoke(_ s: UserSession) {
        Task {
            guard await model.authenticate(reason: "Sign out a session of \(user.username)") else { return }
            do {
                let id = user.id
                try await model.call { try await $0.send("DELETE", "/api/users/\(id)/sessions/\(s.ref)") }
                notice = "Session signed out."
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func toggleDisabled() {
        Task {
            guard await model.authenticate(reason: disabled ? "Enable \(user.username)" : "Disable \(user.username)") else { return }
            do {
                let id = user.id
                let next = !disabled
                try await model.call { try await $0.send("PUT", "/api/users/\(id)", body: ["disabled": next]) }
                disabled = next
                notice = next ? "Account disabled." : "Account enabled."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func deleteUser() {
        guard typedName.trimmingCharacters(in: .whitespaces) == user.username else {
            error = "The name did not match, so nothing was deleted."
            typedName = ""
            return
        }
        typedName = ""
        Task {
            guard await model.authenticate(reason: "Delete \(user.username)") else { return }
            do {
                let id = user.id
                try await model.call { try await $0.send("DELETE", "/api/users/\(id)") }
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func run(_ action: Action) {
        Task {
            guard await model.authenticate(reason: action == .reset2FA ? "Reset two-factor" : "Sign out everywhere") else { return }
            do {
                let id = user.id
                switch action {
                case .signOutAll: try await model.call { try await $0.send("DELETE", "/api/users/\(id)/sessions") }
                case .reset2FA: try await model.call { try await $0.send("POST", "/api/users/\(id)/reset-2fa") }
                }
                notice = action == .reset2FA ? "Two-factor reset." : "Signed out everywhere."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

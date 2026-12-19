import SwiftUI

/// Panel administration: version and restart, accounts, the audit log and cluster nodes.
/// Every screen here is checked by the panel against the signed-in account's powers; an account
/// without them just sees the panel's refusal message.
struct AdminView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen {
            VStack(alignment: .leading, spacing: Spacing.s + 2) {
                Text("Server").appText(.subheadStrong).foregroundStyle(.secondary)
                NavigationLink { PanelStatusView() } label: { LinkRow(icon: "server.rack", title: "Panel", subtitle: "Updates, settings, backups") }
                Text("People").appText(.subheadStrong).foregroundStyle(.secondary).padding(.top, Spacing.s)
                NavigationLink { UsersView() } label: { LinkRow(icon: "person.2.fill", title: "Users") }
                NavigationLink { RequestsView() } label: { LinkRow(icon: "person.badge.clock", title: "Account requests") }
                NavigationLink { AuditView() } label: { LinkRow(icon: "list.bullet.rectangle", title: "Activity") }
                Text("You").appText(.subheadStrong).foregroundStyle(.secondary).padding(.top, Spacing.s)
                NavigationLink { MyAccountView() } label: { LinkRow(icon: "person.crop.circle", title: "My account", subtitle: "Password, sessions, two-factor") }
                DisclosureGroup("Advanced") {
                    VStack(spacing: Spacing.s + 2) {
                        NavigationLink { ModulesView() } label: { LinkRow(icon: "square.stack.3d.up", title: "Modules") }
                        NavigationLink { GitConnectionsView() } label: { LinkRow(icon: "key.viewfinder", title: "Git connections") }
                    }
                    .padding(.top, Spacing.s)
                }
                .appText(.subheadStrong)
                .padding(Spacing.m + Spacing.xxs)
                .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
                .padding(.top, Spacing.s)
            }
            .buttonStyle(.plain)

            BentoTile {
                VStack(alignment: .leading, spacing: Spacing.s + 2) {
                    InfoRow(label: "Connected to", value: model.serverURL?.host ?? "")
                    InfoRow(label: "This device", value: model.deviceName)
                }
            }
            Button(role: .destructive) {
                Task { await model.signOut() }
            } label: {
                Label("Sign out and forget this device", systemImage: "rectangle.portrait.and.arrow.right")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
            Text("Signing out ends this device's session on the panel.")
                .appText(.footnote).foregroundStyle(.secondary)
        }
        .navigationTitle("Admin")
    }
}

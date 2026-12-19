import SwiftUI

/// Panel administration: version and restart, accounts, the audit log and cluster nodes.
/// Every screen here is checked by the panel against the signed-in account's powers; an account
/// without them just sees the panel's refusal message.
struct AdminView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen {
            VStack(alignment: .leading, spacing: Spacing.s + 2) {
                Text("Admin Panel").appText(.subheadStrong).foregroundStyle(.secondary)
                NavigationLink { UsersView() } label: { LinkRow(icon: "person.2.fill", title: "Users") }
                NavigationLink { RequestsView() } label: { LinkRow(icon: "person.badge.clock", title: "Requests", subtitle: "People asking for an account") }
                NavigationLink { NodesView() } label: { LinkRow(icon: "server.rack", title: "Nodes") }
                NavigationLink { ModulesView() } label: { LinkRow(icon: "square.stack.3d.up", title: "VPS Modules") }
                NavigationLink { PortConfigView() } label: { LinkRow(icon: "number.square", title: "Port Config") }
                NavigationLink { MoveAppsView() } label: { LinkRow(icon: "arrow.left.arrow.right", title: "Move Apps") }
                NavigationLink { AppConfigsView() } label: { LinkRow(icon: "gauge.with.needle", title: "App Configs", subtitle: "CPU, memory and disk limits") }
                NavigationLink { PanelStatusView() } label: { LinkRow(icon: "gearshape", title: "Platform Settings", subtitle: "Updates, monitor, backups") }
                NavigationLink { AuditView() } label: { LinkRow(icon: "list.bullet.rectangle", title: "Audit") }
                Text("You").appText(.subheadStrong).foregroundStyle(.secondary).padding(.top, Spacing.s)
                NavigationLink { MyAccountView() } label: { LinkRow(icon: "person.crop.circle", title: "Account", subtitle: "Profile, password, sessions, two-factor") }
                NavigationLink { GitConnectionsView() } label: { LinkRow(icon: "key.viewfinder", title: "Git connections") }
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
        .navigationTitle("Admin Panel")
    }
}

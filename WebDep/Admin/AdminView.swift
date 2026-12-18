import SwiftUI

/// Panel administration: version and restart, accounts, the audit log and cluster nodes.
/// Every screen here is checked by the panel against the signed-in account's powers; an account
/// without them just sees the panel's refusal message.
struct AdminView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Screen {
            VStack(spacing: 10) {
                NavigationLink { MyAccountView() } label: { LinkRow(icon: "person.crop.circle", title: "My account") }
                NavigationLink { PanelStatusView() } label: { LinkRow(icon: "server.rack", title: "Panel") }
                NavigationLink { RequestsView() } label: { LinkRow(icon: "person.badge.clock", title: "Account requests") }
                NavigationLink { UsersView() } label: { LinkRow(icon: "person.2.fill", title: "Users") }
                NavigationLink { AuditView() } label: { LinkRow(icon: "list.bullet.rectangle", title: "Audit log") }
                NavigationLink { GitConnectionsView() } label: { LinkRow(icon: "key.viewfinder", title: "Git connections") }
                NavigationLink { JSONScreen(title: "Modules", path: "/api/cluster/modules") } label: { LinkRow(icon: "square.stack.3d.up", title: "Modules") }
                NavigationLink { NodesView() } label: { LinkRow(icon: "point.3.connected.trianglepath.dotted", title: "Nodes") }
            }
            .buttonStyle(.plain)

            Card {
                VStack(alignment: .leading, spacing: 10) {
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

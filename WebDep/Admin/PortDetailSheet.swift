import SwiftUI

/// One port: who uses it, or what you can do with it.
struct PortDetailSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let node: ClusterNodeInfo
    let port: NodePortsReply.PoolPort
    let onChange: (NodePortsReply?) -> Void

    @State private var newPort = ""
    @State private var error: String?
    @State private var busy = false
    @State private var confirmRemove = false

    private var pill: (String, StatusPill.State) {
        switch port.state {
        case .used: ("In use", .good)
        case .extra: ("Extra port", .good)
        case .free: ("Open, free", .good)
        case .closed: ("Closed", .idle)
        }
    }

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                BentoTile {
                    HStack {
                        BigNumber(value: String(port.port))
                        Spacer()
                        StatusPill(text: pill.0, state: pill.1)
                    }
                    if port.manual { Text("Added by hand").appText(.caption).foregroundStyle(.secondary) }
                    if !port.inPool { Text("Outside the port range").appText(.caption).foregroundStyle(.secondary) }
                }
                if let u = port.usedBy { used(u) } else { free() }
            }
            .navigationTitle("Port \(port.port)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .confirmAlert("Remove port \(port.port)?", isPresented: $confirmRemove) {
                Button("Remove", role: .destructive) { request("DELETE", "/ports/\(port.port)", nil, closes: true) }
            } message: {
                Text("It leaves this node's list and is closed in the firewall.")
            }
        }
    }

    @ViewBuilder private func used(_ u: NodePortsReply.PoolPort.User) -> some View {
        BentoTile {
            Text(u.name).appText(.bodyMedium)
            Text("\(Kind.label(forPortKind: u.kind)) · \(u.running ? "Running" : "Stopped")\(u.role == "extra" ? " · extra port" : "")").appText(.caption).foregroundStyle(.secondary)
            if u.role == "main", let a = u.access {
                Text(accessText(a)).appText(.footnote).foregroundStyle(.secondary)
            }
        }
        if u.role == "main" {
            BentoTile(title: "Change port", icon: "number") {
                TextField("New port, or empty for the next free one", text: $newPort).keyboardType(.numberPad)
                Button { changePort(u) } label: { Text("Change port").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(ActionButtonStyle()).disabled(busy)
                Text("Updates its firewall and domain routes.").appText(.caption).foregroundStyle(.secondary)
            }
        } else {
            Text("Change extra ports in Admin Panel, App Configs.").appText(.footnote).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func free() -> some View {
        BentoTile {
            Text(port.public ? "Public" : "Private").appText(.bodyMedium)
            Text(port.public ? "Anyone on the internet can reach it while it is open." : "Only this server, the web server and the mesh can reach it.").appText(.footnote).foregroundStyle(.secondary)
        }
        VStack(spacing: Spacing.s) {
            Button { request("PATCH", "/ports", ["ports": String(port.port), "open": !port.open]) } label: {
                Label(port.open ? "Close port" : "Open port", systemImage: port.open ? "lock" : "lock.open").frame(maxWidth: .infinity, minHeight: 44)
            }.buttonStyle(ActionButtonStyle())
            Button { request("PATCH", "/ports", ["ports": String(port.port), "public": !port.public]) } label: {
                Label(port.public ? "Make private" : "Make public", systemImage: port.public ? "eye.slash" : "globe").frame(maxWidth: .infinity, minHeight: 44)
            }.buttonStyle(ActionButtonStyle())
            Button(role: .destructive) { confirmRemove = true } label: { Label("Remove port", systemImage: "trash").frame(maxWidth: .infinity, minHeight: 44) }
                .buttonStyle(ActionButtonStyle(tint: .red))
        }
        .disabled(busy)
        Text(port.open ? "The next new or moved app on this node takes the lowest free port." : "Closed ports are blocked in the firewall and never handed out.").appText(.footnote).foregroundStyle(.secondary)
    }

    private func accessText(_ a: String) -> String {
        switch a {
        case "public": "Public: anyone on the internet can reach it"
        case "allowlist": "Allowlist: only the IPs set in the app"
        default: "Private: only this server, the web server and the mesh"
        }
    }

    private func request(_ method: String, _ suffix: String, _ body: [String: Any]?, closes: Bool = false) {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change port \(port.port)") else { return }
            do {
                let id = node.id
                let data = try await model.call { try await $0.send(method, "/api/cluster/nodes/\(id)\(suffix)", body: body) }
                onChange(try? JSONCoding.decoder.decode(NodePortsReply.self, from: data))
                if closes { dismiss() }
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func changePort(_ u: NodePortsReply.PoolPort.User) {
        let typed = newPort.trimmingCharacters(in: .whitespaces)
        guard typed.isEmpty || Int(typed) != nil else { error = "Enter a port number."; return }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change the port of \(u.name)") else { return }
            do {
                let base = u.kind == "database" ? "/api/databases/\(u.id)" : "/api/projects/\(u.id)"
                let body: [String: Any] = ["port": Int(typed) as Any? ?? NSNull()]
                try await model.call { try await $0.send("PUT", "\(base)/port", body: body) }
                onChange(nil)
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

extension Kind {
    static func label(forPortKind kind: String) -> String {
        switch kind {
        case "website": "Website"
        case "service": "Service"
        case "database": "Database"
        default: kind.capitalized
        }
    }
}

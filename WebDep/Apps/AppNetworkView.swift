import SwiftUI

/// Port, extra ports, bind IP and the generated web server (Caddy) config for one app.
struct AppNetworkView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    @State private var port = ""
    @State private var extraPorts = ""
    @State private var bindIP = ""
    @State private var autoPort = false
    @State private var anyIP = true
    @State private var caddy: CaddyConfig?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    struct CaddyConfig: Decodable { let config: String; let domains: [String] }

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            SectionTitle("Port")
            ToggleRow(title: "Pick the port automatically", subtitle: "The panel uses the next free port in the node's range.", isOn: $autoPort)
            if !autoPort {
                FieldBox(icon: "number") { TextField("Port", text: $port).keyboardType(.numberPad) }
            }
            Button { send("port", body: ["port": autoPort ? NSNull() : (Int(port) as Any? ?? NSNull())], done: "Port updated.") } label: { Text("Save port") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            SectionTitle("Extra ports")
            FieldBox(icon: "number.square") {
                TextField("Comma separated, for example 8080, 9000-9010", text: $extraPorts).autocorrectionDisabled()
            }
            Button { send("extra-ports", body: ["ports": extraPorts], done: "Extra ports updated.") } label: { Text("Save extra ports") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            SectionTitle("Bind IP")
            ToggleRow(title: "Serve on every address", subtitle: "Turn off to answer on one IP address only.", isOn: $anyIP)
            if !anyIP {
                FieldBox(icon: "network") {
                    TextField("IP address", text: $bindIP).textInputAutocapitalization(.never).keyboardType(.numbersAndPunctuation).autocorrectionDisabled()
                }
            }
            Button { send("ip", body: ["ip": anyIP ? "" : bindIP], done: "Bind IP updated.") } label: { Text("Save bind IP") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            Text("Ports, extra ports and the bind IP need an admin account and a node port range.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)

            if let caddy {
                SectionTitle("Web server config")
                Card {
                    Text(caddy.config).appText(.monoSmall).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                Button { applyCaddy() } label: { Label("Apply to the web server", systemImage: "arrow.triangle.2.circlepath") }
                    .buttonStyle(ActionButtonStyle(tint: .orange)).disabled(busy)
            }
        }
        .navigationTitle("Network")
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
    }

    private func load() async {
        let id = projectID
        if let p = try? await model.call({ try await $0.getObject("/api/projects/\(id)") }) {
            if let n = p["assigned_port"] as? Int ?? p["port"] as? Int { port = String(n) }
            bindIP = p["bind_ip"] as? String ?? ""
            anyIP = bindIP.isEmpty
        }
        caddy = try? await model.call { try await $0.get(CaddyConfig.self, "/api/projects/\(id)/caddy") }
    }

    private func send(_ path: String, body: [String: Any], done: String) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change network settings") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("PUT", "/api/projects/\(id)/\(path)", body: body) }
                notice = done
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func applyCaddy() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Apply the web server config") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/caddy/apply") }
                notice = "Applied."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

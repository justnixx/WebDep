import SwiftUI

/// Port, extra ports, linking to an app, moving to another node and deleting.
struct DatabaseManageView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let database: ManagedDB
    var onDeleted: () -> Void = {}

    @State private var port = ""
    @State private var extraPorts = ""
    @State private var apps: [OverviewProject] = []
    @State private var nodes: [ClusterNodeInfo] = []
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var confirmDelete = false
    @State private var autoPort = false
    @State private var typedName = ""

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }

            SectionTitle("Port")
            ToggleRow(title: "Pick the port automatically", isOn: $autoPort)
            if !autoPort { FieldBox(icon: "number") { TextField("Port", text: $port).keyboardType(.numberPad) } }
            Button { run("PUT", "port", ["port": autoPort ? NSNull() : (Int(port) as Any? ?? NSNull())], "Port updated.", reason: "Change the database port") } label: { Text("Save port") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)
            FieldBox(icon: "number.square") { TextField("Extra ports, for example 5433, 5434", text: $extraPorts).autocorrectionDisabled() }
            Button { run("PUT", "extra-ports", ["ports": extraPorts], "Extra ports updated.", reason: "Change extra ports") } label: { Text("Save extra ports") }
                .buttonStyle(ActionButtonStyle()).disabled(busy)

            SectionTitle("Linked app")
            Card {
                HStack {
                    Text(database.linkedProjectName.map { "Linked to \($0)" } ?? "Not linked").appText(.subhead)
                    Spacer()
                    Menu {
                        ForEach(apps) { app in
                            Button(app.project.name) { run("POST", "link", ["projectId": app.id], "Linked to \(app.project.name).", reason: "Link the database") }
                        }
                        if database.linkedProjectName != nil {
                            Button("Unlink", role: .destructive) { run("POST", "unlink", [:], "Unlinked.", reason: "Unlink the database") }
                        }
                    } label: { Text("Change").appText(.subheadStrong) }
                }
            }
            Text("Linking writes the connection variables into the app's environment.")
                .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)

            if nodes.count > 1 {
                SectionTitle("Move")
                Card {
                    HStack {
                        Text("Move to another node").appText(.subhead)
                        Spacer()
                        Menu {
                            ForEach(nodes.filter { $0.id != database.nodeId }) { node in
                                Button(node.title) { run("POST", "move", ["nodeId": node.id], "Move started.", reason: "Move the database") }
                            }
                        } label: { Text("Choose").appText(.subheadStrong) }
                    }
                }
            }

            SectionTitle("Danger zone")
            Button(role: .destructive) { confirmDelete = true } label: { Label("Delete database", systemImage: "trash") }
                .buttonStyle(ActionButtonStyle(tint: .red))
        }
        .navigationTitle("Manage")
        .navigationBarTitleDisplayMode(.inline)
        .appAlert("Delete \(database.name)?", isPresented: $confirmDelete) {
            TextField("Type the database name", text: $typedName).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Delete", role: .destructive) { delete() }
            Button("Cancel", role: .cancel) { typedName = "" }
        } message: {
            Text("This permanently removes the database, its data and its backups. It cannot be undone. Type \"\(database.name)\" to confirm.")
        }
        .task {
            port = String(database.port)
            if let o = try? await model.call({ try await $0.get(Overview.self, "/api/overview") }) { apps = o.projects }
            nodes = (try? await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }) ?? []
        }
    }

    private func run(_ method: String, _ path: String, _ body: [String: Any], _ done: String, reason: String) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: reason) else { return }
            do {
                let id = database.id
                try await model.call { try await $0.send(method, "/api/databases/\(id)/\(path)", body: body) }
                notice = done
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func delete() {
        guard typedName.trimmingCharacters(in: .whitespaces) == database.name else {
            error = "The name did not match, so nothing was deleted."
            typedName = ""
            return
        }
        typedName = ""
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Delete \(database.name)") else { return }
            do {
                let id = database.id
                try await model.call { try await $0.send("DELETE", "/api/databases/\(id)") }
                onDeleted()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

import SwiftUI

struct DatabaseCreateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    @State private var name = ""
    @State private var engine = "postgres"
    @State private var dbUser = ""
    @State private var password = ""
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "cylinder") {
                    TextField("Name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Card {
                    Picker("Engine", selection: $engine) {
                        Text("PostgreSQL").tag("postgres")
                        Text("MariaDB").tag("mariadb")
                        Text("Redis").tag("redis")
                    }
                    .pickerStyle(.segmented)
                }
                if engine != "redis" {
                    FieldBox(icon: "person") {
                        TextField("User (optional)", text: $dbUser).textInputAutocapitalization(.never).autocorrectionDisabled()
                    }
                }
                FieldBox(icon: "lock") {
                    SecureField("Password (leave empty to generate)", text: $password)
                }
                Text("The password is sent once to the panel and is not stored in the app. View it in the panel.")
                    .appText(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let error { ErrorBanner(text: error) }
                Button { create() } label: { Text(busy ? "Creating…" : "Create database") }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .navigationTitle("New database")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    private func create() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Create a database") else { return }
            var body: [String: Any] = ["name": name.trimmingCharacters(in: .whitespaces), "engine": engine]
            if !dbUser.isEmpty { body["dbUser"] = dbUser }
            if !password.isEmpty { body["dbPassword"] = password }
            do {
                try await model.call { try await $0.send("POST", "/api/databases", body: body) }
                password = ""
                await onCreated()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct DatabaseLimitsView: View {
    @Environment(AppModel.self) private var model
    let database: ManagedDB
    @State private var cpu = "0"
    @State private var memory = "0"
    @State private var disk = "0"
    @State private var backups = "0"
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            Card {
                VStack(spacing: 12) {
                    row("CPU (% of one core)", $cpu)
                    row("Memory (MB)", $memory)
                    row("Disk (MB)", $disk)
                    row("Backups kept", $backups)
                    Text("0 means unlimited. CPU and memory apply the next time the database starts. Needs an admin account.")
                        .appText(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Button { save() } label: { Text("Save limits") }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy)
        }
        .navigationTitle("Limits")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ title: String, _ binding: Binding<String>) -> some View {
        HStack {
            Text(title).appText(.subhead)
            Spacer()
            TextField("0", text: binding)
                .keyboardType(.numberPad)
                .multilineTextAlignment(.trailing)
                .frame(width: 100)
                .appText(.mono)
        }
    }

    private func save() {
        guard let c = Int(cpu), let m = Int(memory), let d = Int(disk), let b = Int(backups), c >= 0, m >= 0, d >= 0, b >= 0 else {
            error = "Limits must be whole numbers, 0 or more."
            return
        }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change limits of \(database.name)") else { return }
            do {
                let id = database.id
                try await model.call {
                    try await $0.send("PUT", "/api/databases/\(id)/limits",
                                      body: ["cpu": c, "memoryMb": m, "diskMb": d, "backups": b])
                }
                notice = "Limits saved."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

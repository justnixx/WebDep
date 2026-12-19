import SwiftUI

struct DatabaseCreateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    private struct Engine { let id: String, label: String, port: Int, nameLabel: String, superLabel: String, hint: String }
    private static let engines: [Engine] = [
        .init(id: "postgres", label: "PostgreSQL", port: 5432, nameLabel: "Database name", superLabel: "Superuser privileges", hint: ""),
        .init(id: "mariadb", label: "MariaDB / MySQL", port: 3306, nameLabel: "Database name", superLabel: "Administrator, all privileges on the server", hint: "Runs the MariaDB server installed on the node. Also works for apps that expect MySQL."),
        .init(id: "redis", label: "Redis / Valkey", port: 6379, nameLabel: "Database number (0 to 15)", superLabel: "Admin commands (CONFIG, FLUSHALL, and more)", hint: "Runs the Redis or Valkey server installed on the node. Needs version 6 or newer."),
    ]

    @State private var engine = "postgres"
    @State private var name = ""
    @State private var dbName = ""
    @State private var dbNameTouched = false
    @State private var redisNumber = 0
    @State private var dbUser = "app_user"
    @State private var password = DatabaseCreateSheet.randomPassword()
    @State private var showPassword = false
    @State private var port = ""
    @State private var superuser = false
    @State private var access = "local"
    @State private var ips = ""
    @State private var domain = ""
    @State private var cpu = "0"
    @State private var memory = "0"
    @State private var disk = "0"
    @State private var error: String?
    @State private var busy = false

    private var current: Engine { Self.engines.first { $0.id == engine } ?? Self.engines[0] }

    var body: some View {
        NavigationStack {
            Screen {
                if let error { ErrorBanner(text: error) }
                ChipBar(options: Self.engines.map { ($0.label, $0.id) }, selection: $engine)
                if !current.hint.isEmpty { Text(current.hint).appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading) }
                FieldBox(icon: "cylinder") {
                    TextField("Display name", text: $name).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .onChange(of: name) { _, v in if !dbNameTouched && engine != "redis" { dbName = Self.dbSlug(v) } }
                }
                if engine == "redis" {
                    StepperRow(title: LocalizedStringKey(current.nameLabel), value: $redisNumber, range: 0...15) { "Database \($0)" }
                } else {
                    FieldBox(icon: "textformat") {
                        TextField(current.nameLabel, text: $dbName).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .onChange(of: dbName) { _, v in if v != Self.dbSlug(name) { dbNameTouched = true } }
                    }
                    FieldBox(icon: "person") { TextField("User", text: $dbUser).textInputAutocapitalization(.never).autocorrectionDisabled() }
                }
                BentoTile(title: "Password", icon: "lock") {
                    HStack {
                        Group {
                            if showPassword { TextField("Password", text: $password) } else { SecureField("Password", text: $password) }
                        }
                        .textInputAutocapitalization(.never).autocorrectionDisabled().appText(.mono)
                        Button { showPassword.toggle() } label: { Image(systemName: showPassword ? "eye.slash" : "eye") }.accessibilityLabel(showPassword ? "Hide password" : "Show password")
                        Button { password = Self.randomPassword(); showPassword = true } label: { Image(systemName: "arrow.triangle.2.circlepath") }.accessibilityLabel("Generate a new password")
                    }
                }
                Text("The password is sent once to the panel and is not stored in the app. You see it again in the database's connection details, after Face ID.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                PortField(port: $port, base: current.port)
                ToggleRow(title: LocalizedStringKey(current.superLabel), isOn: $superuser)
                AccessPolicyRows(mode: $access, ips: $ips)
                FieldBox(icon: "globe") {
                    TextField("Domain (optional)", text: $domain).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                }
                LimitsSection(cpu: $cpu, memory: $memory, disk: $disk)
                Button { create() } label: { Text(busy ? "Creating…" : "Create database") }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty || (access == "allowlist" && ips.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
            }
            .navigationTitle("New database")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
    }

    static func dbSlug(_ text: String) -> String {
        var s = String(text.lowercased().map { $0.isLetter || $0.isNumber ? $0 : "_" })
        s = s.split(separator: "_", omittingEmptySubsequences: true).joined(separator: "_")
        if let first = s.first, first.isNumber { s = "db_" + s }
        return String(s.prefix(48))
    }

    static func randomPassword() -> String {
        let chars = Array("abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789-_.~")
        return String((0..<24).map { _ in chars.randomElement() ?? "a" })
    }

    private func create() {
        busy = true
        error = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Create a database") else { return }
            var body: [String: Any] = [
                "name": name.trimmingCharacters(in: .whitespaces), "engine": engine,
                "dbName": engine == "redis" ? String(redisNumber) : dbName, "dbUser": engine == "redis" ? "default" : dbUser,
                "dbPassword": password, "port": Int(port) ?? 0, "isSuperuser": superuser,
                "accessMode": access, "allowedIps": ips.trimmingCharacters(in: .whitespacesAndNewlines),
                "limits": ["cpu": Int(cpu) ?? 0, "memoryMb": Int(memory) ?? 0, "diskMb": Int(disk) ?? 0, "backups": 0],
            ]
            let d = domain.trimmingCharacters(in: .whitespaces)
            if !d.isEmpty { body["domain"] = d }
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
                    LimitRow(title: "CPU", value: $cpu, unit: "% of one core", step: 10, initial: 100)
                    LimitRow(title: "Memory", value: $memory, unit: " MB", step: 64, initial: 512)
                    LimitRow(title: "Disk", value: $disk, unit: " MB", step: 256, initial: 2048)
                    LimitRow(title: "Backups kept", value: $backups, unit: "", step: 1, initial: 5)
                    Text("CPU and memory apply the next time the database starts. Needs an admin account.")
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

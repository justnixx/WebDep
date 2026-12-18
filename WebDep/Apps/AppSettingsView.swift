import SwiftUI

struct AppSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectID: Int
    let name: String
    var onDeleted: () -> Void = {}

    @State private var settings: ProjectSettings?
    @State private var cpu = ""
    @State private var memory = ""
    @State private var disk = ""
    @State private var backups = ""
    @State private var error: String?
    @State private var notice: String?
    @State private var confirmDelete = false
    @State private var typedName = ""
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }

            SectionTitle("Maintenance")
            Card {
                Toggle(isOn: Binding(
                    get: { settings?.inMaintenance ?? false },
                    set: { setMaintenance($0) }
                )) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Maintenance page")
                        Text("Visitors see the maintenance page while it is on.")
                            .appText(.caption).foregroundStyle(.secondary)
                    }
                }
                .tint(Brand.blue)
                .disabled(settings == nil || busy)
            }

            SectionTitle("Limits")
            Card {
                VStack(spacing: 12) {
                    limitField("CPU (% of one core)", $cpu)
                    limitField("Memory (MB)", $memory)
                    limitField("Disk (MB)", $disk)
                    limitField("Backups kept", $backups)
                    Text("0 means unlimited. Changing CPU or memory restarts a running app. Needs an admin account.")
                        .appText(.footnote).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            Button { saveLimits() } label: { Text("Save limits") }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || settings == nil)

            SectionTitle("Danger zone")
            Button(role: .destructive) { confirmDelete = true } label: {
                Label("Delete app", systemImage: "trash")
            }
            .buttonStyle(ActionButtonStyle(tint: .red))
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Delete \(name)?", isPresented: $confirmDelete) {
            TextField("Type the app name", text: $typedName).textInputAutocapitalization(.never)
            Button("Delete", role: .destructive) { delete() }
            Button("Cancel", role: .cancel) { typedName = "" }
        } message: {
            Text("This permanently removes the app, its files, container data and cache. It cannot be undone. Type \"\(name)\" to confirm.")
        }
        .task { await load() }
    }

    private func limitField(_ title: String, _ binding: Binding<String>) -> some View {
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

    private func load() async {
        do {
            let id = projectID
            let s = try await model.call { try await $0.get(ProjectSettings.self, "/api/projects/\(id)") }
            settings = s
            cpu = String(s.cpuLimit ?? 0)
            memory = String(s.memoryLimitMb ?? 0)
            disk = String(s.diskLimitMb ?? 0)
            backups = String(s.backupLimit ?? 0)
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func setMaintenance(_ on: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let id = projectID
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/maintenance", body: ["enabled": on]) }
                notice = on ? "Maintenance page on." : "Maintenance page off."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func saveLimits() {
        guard let c = Int(cpu), let m = Int(memory), let d = Int(disk), let b = Int(backups), c >= 0, m >= 0, d >= 0, b >= 0 else {
            error = "Limits must be whole numbers, 0 or more."
            return
        }
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change limits of \(name)") else { return }
            do {
                let id = projectID
                try await model.call {
                    try await $0.send("PUT", "/api/projects/\(id)/limits",
                                      body: ["cpu": c, "memoryMb": m, "diskMb": d, "backups": b])
                }
                notice = "Limits saved."
                error = nil
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func delete() {
        guard typedName.trimmingCharacters(in: .whitespaces) == name else {
            error = "The name did not match, so nothing was deleted."
            typedName = ""
            return
        }
        typedName = ""
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Delete \(name)") else { return }
            do {
                let id = projectID
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)") }
                onDeleted()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

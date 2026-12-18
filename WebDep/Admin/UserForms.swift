import SwiftUI

struct UserCreateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var onCreated: () async -> Void

    @State private var username = ""
    @State private var displayName = ""
    @State private var email = ""
    @State private var password = ""
    @State private var role = "user"
    @State private var mustChange = true
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Screen {
                FieldBox(icon: "person") {
                    TextField("Username", text: $username).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("user.username")
                }
                FieldBox(icon: "person.text.rectangle") {
                    TextField("Display name (optional)", text: $displayName)
                }
                FieldBox(icon: "envelope") {
                    TextField("Email (optional)", text: $email).textInputAutocapitalization(.never).keyboardType(.emailAddress).autocorrectionDisabled()
                }
                FieldBox(icon: "lock") {
                    SecureField("Temporary password", text: $password).accessibilityIdentifier("user.password")
                }
                Card {
                    Picker("Role", selection: $role) {
                        Text("User").tag("user")
                        Text("Admin").tag("admin")
                    }
                    .pickerStyle(.segmented)
                }
                Card { Toggle("Ask for a new password at first sign-in", isOn: $mustChange).tint(Brand.blue) }
                Text("The password is sent once to the panel and is not stored in the app. Give per-app access afterwards from the panel.")
                    .appText(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let error { ErrorBanner(text: error) }
                Button { create() } label: { Text(busy ? "Creating…" : "Create user") }
                    .buttonStyle(BrandButtonStyle())
                    .disabled(busy || username.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty)
                    .accessibilityIdentifier("user.create")
            }
            .navigationTitle("New user")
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
            guard await model.authenticate(reason: "Create a user") else { return }
            let body: [String: Any] = [
                "username": username.trimmingCharacters(in: .whitespaces),
                "password": password,
                "email": email.trimmingCharacters(in: .whitespaces),
                "displayName": displayName.trimmingCharacters(in: .whitespaces),
                "role": role,
                "mustChangePassword": mustChange,
            ]
            do {
                try await model.call { try await $0.send("POST", "/api/users", body: body) }
                password = ""
                await onCreated()
                dismiss()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

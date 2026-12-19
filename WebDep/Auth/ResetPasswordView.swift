import SwiftUI

/// Sets a new password from a reset link an admin created. No sign-in needed.
struct ResetPasswordView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var link = ""
    @State private var password = ""
    @State private var confirm = ""
    @State private var busy = false
    @State private var error: String?
    @State private var done = false

    private var parsed: (server: URL, token: String)? { Self.parse(link) }
    private var canSubmit: Bool { parsed != nil && password.count >= 8 && password == confirm }

    var body: some View {
        NavigationStack {
            Screen {
                if done {
                    NoticeBanner(text: "Password changed. You can connect now.")
                    Button { dismiss() } label: { Text("Done") }.buttonStyle(BrandButtonStyle())
                } else {
                    Text("Ask a panel admin for a reset link, then paste it here.").appText(.footnote).foregroundStyle(.secondary)
                    if let error { ErrorBanner(text: error) }
                    FieldBox(icon: "link") {
                        TextField("Reset link", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    }
                    FieldBox(icon: "lock") { SecureField("New password (8+ characters)", text: $password).textContentType(.newPassword) }
                    FieldBox(icon: "lock.rotation") { SecureField("Repeat password", text: $confirm).textContentType(.newPassword) }
                    if !confirm.isEmpty && password != confirm {
                        Text("Passwords do not match.").appText(.footnote).foregroundStyle(Color.statusDanger)
                    }
                    Button { submit() } label: {
                        HStack(spacing: Spacing.s) {
                            if busy { ProgressView().tint(.white) }
                            Text("Set new password")
                        }
                    }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || !canSubmit)
                }
            }
            .navigationTitle("Reset password")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }

    /// Accepts the full link (`https://panel/?reset=TOKEN`).
    static func parse(_ text: String) -> (server: URL, token: String)? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let comps = URLComponents(string: trimmed),
              let token = comps.queryItems?.first(where: { $0.name == "reset" })?.value, !token.isEmpty,
              let host = comps.host, !host.isEmpty else { return nil }
        var base = URLComponents()
        base.scheme = "https"
        base.host = host
        base.port = comps.port
        guard let url = base.url, let server = ServerURL.normalize(url.absoluteString) else { return nil }
        return (server, token)
    }

    private func submit() {
        guard let target = parsed else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                let client = APIClient(baseURL: target.server, token: nil)
                try await client.send("POST", "/api/auth/reset", body: ["token": target.token, "password": password])
                password = ""
                confirm = ""
                done = true
            } catch {
                self.error = describe(error)
            }
        }
    }
}

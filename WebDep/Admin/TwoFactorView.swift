import SwiftUI
import UIKit

/// Turn two-factor sign-in on or off. Setup shows the secret to add to an authenticator app.
struct TwoFactorView: View {
    @Environment(AppModel.self) private var model
    let enabled: Bool
    var onChanged: () async -> Void

    @State private var password = ""
    @State private var code = ""
    @State private var setup: TwoFactorSetup?
    @State private var backupCodes: [String]?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        Screen {
            if let error { ErrorBanner(text: error) }
            if let backupCodes {
                SectionTitle("Recovery codes")
                Text("Save these now. Each works once if you lose your authenticator. They are not shown again.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                Card {
                    VStack(alignment: .leading, spacing: Spacing.xs) {
                        ForEach(backupCodes, id: \.self) { Text($0).appText(.mono).textSelection(.enabled) }
                    }
                }
            } else if let setup {
                SectionTitle("Add to your authenticator")
                Card {
                    VStack(alignment: .leading, spacing: Spacing.s) {
                        Text("Secret").appText(.caption).foregroundStyle(.secondary)
                        Text(setup.secret).appText(.mono).textSelection(.enabled)
                    }
                }
                if let url = URL(string: setup.otpauthUrl) {
                    Button { UIApplication.shared.open(url) } label: { Label("Open in authenticator app", systemImage: "arrow.up.forward.app") }
                        .buttonStyle(ActionButtonStyle())
                }
                FieldBox(icon: "number") { TextField("6-digit code", text: $code).keyboardType(.numberPad) }
                Button { enable() } label: { Text("Turn on") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || code.count < 6)
            } else if enabled {
                Text("Two-factor sign-in is on. To turn it off, confirm with your password and a current code.")
                    .appText(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                FieldBox(icon: "lock") { SecureField("Password", text: $password) }
                FieldBox(icon: "number") { TextField("Current code", text: $code).keyboardType(.numberPad) }
                Button(role: .destructive) { disable() } label: { Text("Turn off") }
                    .buttonStyle(ActionButtonStyle(tint: .red)).disabled(busy || password.isEmpty || code.isEmpty)
            } else {
                Text("Add a second step to sign-in using an authenticator app.").appText(.footnote).foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                FieldBox(icon: "lock") { SecureField("Password", text: $password) }
                Button { start() } label: { Text("Set up") }
                    .buttonStyle(BrandButtonStyle()).disabled(busy || password.isEmpty)
            }
        }
        .navigationTitle("Two-factor")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func start() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Set up two-factor") else { return }
            do {
                let p = password
                setup = try await model.call { try await $0.postDecoded(TwoFactorSetup.self, "/api/auth/2fa/setup", body: ["password": p]) }
                password = ""
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func enable() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let c = code
                backupCodes = try await model.call { try await $0.postDecoded(TwoFactorEnabled.self, "/api/auth/2fa/enable", body: ["code": c]) }.backupCodes
                setup = nil
                code = ""
                error = nil
                await onChanged()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func disable() {
        busy = true
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Turn off two-factor") else { return }
            do {
                let (p, c) = (password, code)
                try await model.call { try await $0.send("POST", "/api/auth/2fa/disable", body: ["password": p, "code": c]) }
                password = ""; code = ""
                error = nil
                await onChanged()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

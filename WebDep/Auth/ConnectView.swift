import SwiftUI

struct ConnectView: View {
    /// Shown as a sheet to add another panel, instead of as the first screen.
    var embedded = false
    @Environment(AppModel.self) private var model

    @State private var address = ""
    @State private var username = ""
    @State private var password = ""
    @State private var code = ""
    @State private var mfaToken: String?
    @State private var pairing: Pairing?
    @State private var server: URL?
    @State private var busy = false
    @State private var webPairing = WebPairing()
    @State private var error: String?
    @State private var showReset = false

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                VStack(spacing: 10) {
                    Image("Logo")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 88, height: 88)
                        .shadow(color: Brand.blue.opacity(0.35), radius: 18, y: 8)
                    Text("WebDep").appText(.display)
                    Text(mfaToken == nil ? (embedded ? "Add another panel" : "Connect to your panel") : "Two-factor verification")
                        .appText(.subhead).foregroundStyle(.secondary)
                }
                .padding(.top, 48)

                VStack(spacing: 12) {
                    if mfaToken == nil {
                        FieldBox(icon: "globe") {
                            TextField("Panel address", text: $address)
                                .textInputAutocapitalization(.never)
                                .keyboardType(.URL)
                                .autocorrectionDisabled()
                        }
                        FieldBox(icon: "person") {
                            TextField("Username", text: $username)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                        FieldBox(icon: "lock") {
                            SecureField("Password", text: $password)
                        }
                    } else {
                        FieldBox(icon: "number") {
                            TextField("Code", text: $code)
                                .keyboardType(.numbersAndPunctuation)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                        }
                        Text("Enter the code from your authenticator app, or a recovery code.")
                            .appText(.footnote).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                }

                ModelNotice()
                if let error {
                    Label(error, systemImage: "exclamationmark.triangle.fill")
                        .appText(.footnote).foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }

                Button(action: submit) {
                    HStack(spacing: 8) {
                        if busy { ProgressView().tint(.white) }
                        Text(mfaToken == nil ? "Connect" : "Verify")
                    }
                }
                .buttonStyle(BrandButtonStyle())
                .disabled(busy || !canSubmit)

                if mfaToken == nil {
                    Button { passkey() } label: {
                        Label("Sign in with passkey", systemImage: "person.badge.key.fill")
                    }
                    .buttonStyle(ActionButtonStyle())
                    .disabled(busy || address.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("connect.passkey")
                    Text("Uses a passkey you already made on the panel's website.").appText(.caption).foregroundStyle(.secondary)
                }

                Button("Have a reset link?") { showReset = true }
                    .appText(.footnote).foregroundStyle(Brand.blue)
                    .accessibilityIdentifier("connect.reset")

                Text("Your password is used once to pair this device and is never stored. Revoke the device any time from the panel's sessions list.")
                    .appText(.footnote).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 8)
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 32)
        }
        .scrollDismissesKeyboard(.interactively)
        .sheet(isPresented: $showReset) { ResetPasswordView() }
        .toolbar {
            if embedded { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { model.addingPanel = false } } }
        }
        .background(Color.surfaceScreen.ignoresSafeArea())
    }

    private var canSubmit: Bool {
        mfaToken == nil
            ? !address.isEmpty && !username.isEmpty && !password.isEmpty
            : !code.isEmpty
    }

    private func passkey() {
        error = nil
        guard let url = ServerURL.normalize(address) else {
            error = "Enter an https address such as panel.example.com."
            return
        }
        busy = true
        Task {
            defer { busy = false }
            do {
                let token = try await webPairing.pair(server: url, deviceName: model.deviceName)
                model.completePairing(server: url, token: token)
            } catch WebPairing.Failure.cancelled {
                // The sheet was closed on purpose.
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func submit() {
        error = nil
        busy = true
        Task {
            defer { busy = false }
            do {
                let step: PairStep
                if let mfaToken, let pairing {
                    step = try await pairing.verify(mfaToken: mfaToken, code: code.trimmingCharacters(in: .whitespaces))
                } else {
                    guard let url = ServerURL.normalize(address) else {
                        error = "Enter an https address such as panel.example.com."
                        return
                    }
                    let flow = Pairing(server: url, deviceName: model.deviceName)
                    server = url
                    pairing = flow
                    step = try await flow.start(username: username.trimmingCharacters(in: .whitespaces), password: password)
                }
                switch step {
                case .needsCode(let token):
                    mfaToken = token
                    code = ""
                case .paired(let token):
                    if let server { model.completePairing(server: server, token: token) }
                    password = ""
                }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}

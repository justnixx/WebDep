import SwiftUI

struct ConnectView: View {
    @Environment(AppModel.self) private var model

    @State private var address = ""
    @State private var username = ""
    @State private var password = ""
    @State private var code = ""
    @State private var mfaToken: String?
    @State private var pairing: Pairing?
    @State private var server: URL?
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if mfaToken == nil {
                    Section("Panel") {
                        TextField("Panel address", text: $address)
                            .textInputAutocapitalization(.never)
                            .keyboardType(.URL)
                            .autocorrectionDisabled()
                    }
                    Section("Account") {
                        TextField("Username", text: $username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("Password", text: $password)
                    }
                } else {
                    Section("Two-factor code") {
                        TextField("Code", text: $code)
                            .keyboardType(.numbersAndPunctuation)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } footer: {
                        Text("Enter the code from your authenticator app, or a recovery code.")
                    }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
                Section {
                    Button(action: submit) {
                        HStack {
                            Text(mfaToken == nil ? "Connect" : "Verify")
                            if busy { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(busy || !canSubmit)
                } footer: {
                    Text("Your password is used once to pair this device and is never stored. Revoke the device any time from the panel's sessions list.")
                }
            }
            .navigationTitle("Connect to WebDep")
        }
    }

    private var canSubmit: Bool {
        mfaToken == nil
            ? !address.isEmpty && !username.isEmpty && !password.isEmpty
            : !code.isEmpty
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

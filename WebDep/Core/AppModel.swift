import Foundation
import LocalAuthentication
import Observation
import UIKit

@MainActor
@Observable
final class AppModel {
    private static let tokenAccount = "device-token"
    private static let serverKey = "serverURL"

    var serverURL: URL?
    var token: String?
    var isLocked: Bool

    init() {
        let saved = UserDefaults.standard.string(forKey: Self.serverKey).flatMap(URL.init(string:))
        let token = Keychain.load(account: Self.tokenAccount)
        self.serverURL = saved
        self.token = token
        self.isLocked = token != nil
        #if DEBUG
        if DemoMode.isOn {
            self.serverURL = URL(string: "https://demo.example.com")
            self.token = "demo"
            self.isLocked = false
        }
        #endif
    }

    var isSignedIn: Bool { serverURL != nil && token != nil }

    var client: APIClient? {
        guard let serverURL, let token else { return nil }
        return APIClient(baseURL: serverURL, token: token)
    }

    var deviceName: String { UIDevice.current.name }

    func completePairing(server: URL, token: String) {
        UserDefaults.standard.set(server.absoluteString, forKey: Self.serverKey)
        Keychain.save(token, account: Self.tokenAccount)
        self.serverURL = server
        self.token = token
        self.isLocked = false
    }

    /// Ends this device's session on the panel (best effort) and forgets the token.
    func signOut() async {
        if let client { _ = try? await client.send("POST", "/api/auth/logout") }
        forgetToken()
    }

    private func forgetToken() {
        Keychain.delete(account: Self.tokenAccount)
        token = nil
    }

    func lock() {
        if isSignedIn { isLocked = true }
    }

    /// Coming back within this time skips Face ID and keeps the screen you were on.
    static let lockGrace: TimeInterval = 10 * 60
    private var backgroundedAt: Date?

    func didEnterBackground() { backgroundedAt = Date() }

    func didBecomeActive() {
        defer { backgroundedAt = nil }
        guard let left = backgroundedAt else { return }
        if Date().timeIntervalSince(left) > Self.lockGrace { lock() }
    }

    /// Face ID or Touch ID, falling back to the device passcode. A phone with no passcode set
    /// cannot prompt, so it passes without one.
    /// Dialogs on screen. Face ID is asked only once they are gone: a prompt that appears while a
    /// dialog is closing gets cancelled by the system, which looked like a failed action.
    var dialogDepth = 0

    func authenticate(reason: String) async -> Bool {
        var waited = 0
        while dialogDepth > 0 && waited < 40 { try? await Task.sleep(for: .milliseconds(50)); waited += 1 }
        if waited > 0 { try? await Task.sleep(for: .milliseconds(150)) }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return true }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }

    func unlock() async {
        if await authenticate(reason: "Unlock WebDep") { isLocked = false }
    }

    /// Runs a panel call. A 401 means the token was revoked or expired, so the app signs out.
    func call<T>(_ operation: (APIClient) async throws -> T) async throws -> T {
        guard let client else { throw APIError(status: 401, message: "Not signed in.") }
        do {
            return try await operation(client)
        } catch let error as APIError where error.status == 401 {
            forgetToken()
            throw error
        }
    }
}

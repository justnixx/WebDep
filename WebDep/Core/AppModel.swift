import Foundation
import LocalAuthentication
import Observation
import UIKit

@MainActor
@Observable
final class AppModel {
    static let legacyTokenAccount = "device-token"
    static let legacyServerKey = "serverURL"
    static let registryKey = "panels.v1"

    /// Every panel this phone is signed in to, and which one is open.
    private(set) var registry = PanelRegistry()
    /// The active panel's address and device token. Everything in the app talks to this one.
    private(set) var serverURL: URL?
    private(set) var token: String?
    var isLocked = false
    /// Goes up each time the active panel changes, so cached lists and graphs can be dropped.
    private(set) var panelEpoch = 0
    /// Shows the sign-in screen as a sheet, to add another panel.
    var addingPanel = false
    /// A one-time message for the screen, such as "You were signed out of Home server".
    var notice: String?

    init() {
        #if DEBUG
        if DemoMode.isOn {
            let demo = URL(string: "https://demo.example.com")!
            registry.upsert(url: demo)
            serverURL = demo
            token = "demo"
            isLocked = false
            return
        }
        #endif
        registry = Self.loadRegistry()
        isLocked = false
        activate(registry.activeID, bumpEpoch: false)
        isLocked = token != nil
    }

    static func account(_ id: String) -> String { "device-token.\(id)" }

    static func loadRegistry() -> PanelRegistry {
        let defaults = UserDefaults.standard
        if let data = defaults.data(forKey: registryKey), let r = try? JSONDecoder().decode(PanelRegistry.self, from: data) { return r }
        // First launch after the update: the single panel from before becomes the first entry.
        var r = PanelRegistry()
        if let saved = defaults.string(forKey: legacyServerKey).flatMap(URL.init(string:)),
           let old = Keychain.load(account: legacyTokenAccount) {
            let p = r.upsert(url: saved)
            Keychain.save(old, account: account(p.id))
            Keychain.delete(account: legacyTokenAccount)
            defaults.removeObject(forKey: legacyServerKey)
            if let data = try? JSONEncoder().encode(r) { defaults.set(data, forKey: registryKey) }
        }
        return r
    }

    private func persist() {
        #if DEBUG
        if DemoMode.isOn { return }
        #endif
        if let data = try? JSONEncoder().encode(registry) { UserDefaults.standard.set(data, forKey: Self.registryKey) }
    }

    /// Loads the panel's address and token, and tells the screens the panel changed.
    private func activate(_ id: String?, bumpEpoch: Bool = true) {
        verifiedAt = nil
        registry.activeID = id
        if let id { registry.touch(id) }
        if let p = registry.active {
            serverURL = URL(string: p.url)
            token = Keychain.load(account: Self.account(p.id))
        } else {
            serverURL = nil
            token = nil
        }
        persist()
        if bumpEpoch { panelEpoch += 1 }
    }

    var isSignedIn: Bool { serverURL != nil && token != nil }

    var client: APIClient? {
        guard let serverURL, let token else { return nil }
        return APIClient(baseURL: serverURL, token: token)
    }

    var deviceName: String { UIDevice.current.name }

    /// A successful sign-in. The panel is added (or its sign-in replaced) and opened.
    func completePairing(server: URL, token: String) {
        let p = registry.upsert(url: server)
        Keychain.save(token, account: Self.account(p.id))
        activate(p.id)
        isLocked = false
        addingPanel = false
    }

    func switchPanel(_ id: String) {
        guard id != registry.activeID, registry.panels.contains(where: { $0.id == id }) else { return }
        Haptics.selection()
        activate(id)
    }

    func renamePanel(_ id: String, to name: String, icon: String? = nil) {
        registry.rename(id, to: name)
        if let icon { registry.setIcon(id, icon) }
        persist()
    }

    /// Signs this phone out of one panel: its device session is ended on the panel (best effort)
    /// and its token is forgotten. If it was open, another panel opens, or the sign-in screen shows.
    func removePanel(_ id: String) async {
        if id == registry.activeID, let client { _ = try? await client.send("POST", "/api/auth/logout") }
        else if let p = registry.panels.first(where: { $0.id == id }), let url = URL(string: p.url),
                let t = Keychain.load(account: Self.account(id)) {
            _ = try? await APIClient(baseURL: url, token: t).send("POST", "/api/auth/logout")
        }
        dropPanel(id)
    }

    private func dropPanel(_ id: String) {
        Keychain.delete(account: Self.account(id))
        let wasActive = id == registry.activeID
        registry.remove(id)
        if wasActive { activate(registry.activeID) } else { persist() }
    }

    /// Signs out of the open panel only.
    func signOut() async {
        if let id = registry.activeID { await removePanel(id) }
    }

    func signOutEverywhere() async {
        for p in registry.panels { await removePanel(p.id) }
    }

    /// The panel refused the token (revoked or expired): forget that panel and say so.
    private func tokenRejected() {
        guard let p = registry.active else { return }
        notice = "You were signed out of \(p.name). Sign in again to use it."
        dropPanel(p.id)
    }

    func lock() {
        verifiedAt = nil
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

    /// A successful Face ID counts for this long, so a run of actions asks once, not before each one.
    /// Locking the app, signing out or switching panel clears it.
    static let verifiedFor: TimeInterval = 2 * 60
    private var verifiedAt: Date?

    func authenticate(reason: String) async -> Bool {
        if let at = verifiedAt, Date().timeIntervalSince(at) < Self.verifiedFor { return true }
        let ok = await askDevice(reason: reason)
        if ok { verifiedAt = Date() }
        return ok
    }

    private func askDevice(reason: String) async -> Bool {
        var waited = 0
        while dialogDepth > 0 && waited < 40 { try? await Task.sleep(for: .milliseconds(50)); waited += 1 }
        if waited > 0 { try? await Task.sleep(for: .milliseconds(150)) }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else { return true }
        return (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) ?? false
    }

    func unlock() async {
        if await askDevice(reason: "Unlock WebDep") {
            verifiedAt = Date()
            isLocked = false
        }
    }

    /// Runs a panel call. A 401 means the token was revoked or expired, so the app signs out.
    func call<T>(_ operation: (APIClient) async throws -> T) async throws -> T {
        guard let client else { throw APIError(status: 401, message: "Not signed in.") }
        do {
            return try await operation(client)
        } catch let error as APIError where error.status == 401 {
            // Only the panel that was asked: a late answer must not sign out a panel opened since.
            if client.token == token { tokenRejected() }
            throw error
        }
    }
}

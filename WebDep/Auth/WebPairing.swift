import AuthenticationServices
import CryptoKit
import UIKit

/// Signs in with a passkey made on the website. The panel's own "connect the app" page opens in
/// a secure Safari sheet (where the website's passkeys work), and the app collects a one-time code
/// at the end. The code is worth nothing without a secret that never leaves this app (PKCE), and
/// the device token is fetched with a direct call, never carried in a link.
@MainActor
final class WebPairing: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum Failure: LocalizedError {
        case panelTooOld, cancelled, failed(String)
        var errorDescription: String? {
            switch self {
            case .panelTooOld: "Update your panel first. This version of the panel can't sign the app in with a passkey yet."
            case .cancelled: nil
            case .failed(let m): m
            }
        }
    }

    private var session: ASWebAuthenticationSession?

    // MARK: PKCE

    nonisolated static func randomURLSafe(bytes: Int) -> String {
        var data = Data(count: bytes)
        _ = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, bytes, $0.baseAddress!) }
        return base64URL(data)
    }

    nonisolated static func base64URL(_ data: Data) -> String {
        data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    /// What the panel stores: the URL-safe base64 of the SHA-256 of the secret.
    nonisolated static func challenge(for verifier: String) -> String {
        base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    }

    nonisolated static func pageURL(server: URL, challenge: String, state: String, name: String) -> URL? {
        var c = URLComponents(url: server.appendingPathComponent("app-pair.html"), resolvingAgainstBaseURL: false)
        c?.queryItems = [
            URLQueryItem(name: "challenge", value: challenge),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "name", value: name),
        ]
        return c?.url
    }

    /// Reads `webdep://paired?code=...&state=...`; nil for anything else, including a wrong state.
    nonisolated static func code(from callback: URL, expecting state: String) -> String? {
        guard callback.scheme == "webdep", callback.host == "paired",
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              items.first(where: { $0.name == "state" })?.value == state,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty else { return nil }
        return code
    }

    // MARK: Flow

    /// Returns the device token once the user signed in with a passkey and confirmed.
    func pair(server: URL, deviceName: String) async throws -> String {
        try await checkPanelSupportsIt(server)
        let verifier = Self.randomURLSafe(bytes: 32)
        let state = Self.randomURLSafe(bytes: 16)
        guard let url = Self.pageURL(server: server, challenge: Self.challenge(for: verifier), state: state, name: deviceName) else {
            throw Failure.failed("That address does not look right.")
        }
        let callback: URL = try await withCheckedThrowingContinuation { cont in
            let s = ASWebAuthenticationSession(url: url, callbackURLScheme: "webdep") { url, error in
                if let error {
                    if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin { cont.resume(throwing: Failure.cancelled) }
                    else { cont.resume(throwing: Failure.failed(error.localizedDescription)) }
                } else if let url { cont.resume(returning: url) }
                else { cont.resume(throwing: Failure.cancelled) }
            }
            s.presentationContextProvider = self
            // Shares Safari's sign-ins and passkeys, so the website's passkeys are offered.
            s.prefersEphemeralWebBrowserSession = false
            session = s
            if !s.start() { cont.resume(throwing: Failure.failed("Could not open the sign-in sheet.")) }
        }
        session = nil
        guard callback.host != "cancelled" else { throw Failure.cancelled }
        guard let code = Self.code(from: callback, expecting: state) else { throw Failure.failed("The sign-in could not be completed. Try again.") }

        struct Reply: Decodable { let token: String }
        do {
            let data = try await APIClient(baseURL: server, token: nil).send("POST", "/api/auth/device-pair/redeem", body: ["code": code, "verifier": verifier])
            return try JSONCoding.decoder.decode(Reply.self, from: data).token
        } catch let e as APIError {
            throw Failure.failed(e.message)
        }
    }

    /// A panel without the feature answers the page address with its normal app instead.
    private func checkPanelSupportsIt(_ server: URL) async throws {
        var req = URLRequest(url: server.appendingPathComponent("app-pair.html"))
        req.timeoutInterval = 15
        guard let (data, resp) = try? await URLSession.shared.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200,
              String(decoding: data.prefix(4000), as: UTF8.self).contains("app_pair.js") else { throw Failure.panelTooOld }
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
            return scene?.keyWindow ?? ASPresentationAnchor()
        }
    }
}

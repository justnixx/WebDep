import Foundation

struct APIError: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
}

/// Parses the address typed on the connect screen.
enum ServerURL {
    /// `panel.example.com` becomes `https://panel.example.com`. Plain http is accepted only for
    /// addresses on the local network.
    static func normalize(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        if !text.contains("://") { text = "https://" + text }
        guard var parts = URLComponents(string: text),
              let host = parts.host, !host.isEmpty,
              let scheme = parts.scheme?.lowercased() else { return nil }
        guard scheme == "https" || (scheme == "http" && isLocal(host)) else { return nil }
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        return parts.url
    }

    static func isLocal(_ host: String) -> Bool {
        let h = host.lowercased()
        if h == "localhost" || h.hasSuffix(".local") { return true }
        let p = h.split(separator: ".").compactMap { Int($0) }
        guard p.count == 4 else { return false }
        return p[0] == 10 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && (16...31).contains(p[1])) || p[0] == 127
    }
}

enum JSONCoding {
    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()
}

struct APIClient {
    let baseURL: URL
    let token: String?
    let session: URLSession

    /// `useCookies` is for the one-time sign-in that pairs the device. Every other call is
    /// bearer-only, which is what makes the panel skip its CSRF check.
    init(baseURL: URL, token: String?, useCookies: Bool = false) {
        self.baseURL = baseURL
        self.token = token
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = useCookies
        cfg.httpCookieAcceptPolicy = useCookies ? .always : .never
        cfg.timeoutIntervalForRequest = 20
        cfg.waitsForConnectivity = false
        #if DEBUG
        if DemoMode.isOn { cfg.protocolClasses = [DemoURLProtocol.self] }
        #endif
        self.session = URLSession(configuration: cfg)
    }

    func makeRequest(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        csrf: String? = nil,
        timeout: TimeInterval? = nil
    ) throws -> URLRequest {
        guard var parts = URLComponents(url: baseURL.appendingPathComponent(path), resolvingAgainstBaseURL: false) else {
            throw APIError(status: 0, message: "Invalid address.")
        }
        parts.queryItems = query.isEmpty ? nil : query
        guard let url = parts.url else { throw APIError(status: 0, message: "Invalid address.") }
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let timeout { req.timeoutInterval = timeout }
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("WebDep-iOS", forHTTPHeaderField: "User-Agent")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let csrf { req.setValue(csrf, forHTTPHeaderField: "x-csrf-token") }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return req
    }

    @discardableResult
    func send(
        _ method: String,
        _ path: String,
        query: [URLQueryItem] = [],
        body: [String: Any]? = nil,
        csrf: String? = nil,
        timeout: TimeInterval? = nil
    ) async throws -> Data {
        let req = try makeRequest(method, path, query: query, body: body, csrf: csrf, timeout: timeout)
        let (data, resp) = try await session.data(for: req)
        guard let http = resp as? HTTPURLResponse else {
            throw APIError(status: 0, message: "No answer from the panel.")
        }
        guard (200..<300).contains(http.statusCode) else {
            throw APIError(status: http.statusCode, message: Self.message(from: data, status: http.statusCode))
        }
        return data
    }

    func get<T: Decodable>(_ type: T.Type, _ path: String, query: [URLQueryItem] = [], method: String = "GET") async throws -> T {
        let data = try await send(method, path, query: query)
        do {
            return try JSONCoding.decoder.decode(T.self, from: data)
        } catch {
            throw APIError(status: 0, message: "The panel sent something this app version does not understand.")
        }
    }

    func postDecoded<T: Decodable>(_ type: T.Type, _ path: String, body: [String: Any]) async throws -> T {
        let data = try await send("POST", path, body: body)
        do {
            return try JSONCoding.decoder.decode(T.self, from: data)
        } catch {
            throw APIError(status: 0, message: "The panel sent something this app version does not understand.")
        }
    }

    /// The panel answers errors with `{"error": "..."}` or plain text.
    static func message(from data: Data, status: Int) -> String {
        if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let text = obj["error"] as? String, !text.isEmpty {
            return text
        }
        if let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !text.isEmpty, text.count < 300 {
            return text
        }
        return "Panel answered HTTP \(status)."
    }
}

enum PairStep {
    case paired(token: String)
    case needsCode(mfaToken: String)
}

/// Signs in once with the account password (and the 2FA code when enabled), asks the panel for a
/// device token, then signs out of that temporary browser-style session.
struct Pairing {
    let client: APIClient
    let deviceName: String

    init(server: URL, deviceName: String) {
        self.client = APIClient(baseURL: server, token: nil, useCookies: true)
        self.deviceName = deviceName
    }

    func start(username: String, password: String) async throws -> PairStep {
        let data = try await client.send("POST", "/api/auth/login",
                                         body: ["username": username, "password": password])
        return try await finish(data)
    }

    func verify(mfaToken: String, code: String) async throws -> PairStep {
        let data = try await client.send("POST", "/api/auth/2fa/verify-login",
                                         body: ["mfaToken": mfaToken, "code": code])
        return try await finish(data)
    }

    private func finish(_ data: Data) async throws -> PairStep {
        let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        if (obj?["requires2fa"] as? Bool) == true, let mfa = obj?["mfaToken"] as? String {
            return .needsCode(mfaToken: mfa)
        }
        guard let csrf = obj?["csrf"] as? String else {
            throw APIError(status: 0, message: "Unexpected answer from the panel. Is the address a WebDep panel?")
        }
        let out = try await client.send("POST", "/api/auth/device-token", body: ["name": deviceName], csrf: csrf)
        let reply = try? JSONSerialization.jsonObject(with: out) as? [String: Any]
        guard let token = reply?["token"] as? String else {
            throw APIError(status: 0, message: "The panel did not return a device token. Update the panel.")
        }
        _ = try? await client.send("POST", "/api/auth/logout")
        return .paired(token: token)
    }
}

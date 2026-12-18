import Foundation

/// Any JSON value. Used for panel answers whose shape is a report rather than a fixed record
/// (usage, dependencies, settings), so the app can show them without a model per field.
enum JSONValue: Decodable, Equatable {
    case string(String), number(Double), bool(Bool), array([JSONValue]), object([String: JSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else if let o = try? c.decode([String: JSONValue].self) { self = .object(o) }
        else { self = .null }
    }

    var text: String {
        switch self {
        case .string(let s): s
        case .number(let n): n == n.rounded() && abs(n) < 1e15 ? String(Int64(n)) : String(format: "%.2f", n)
        case .bool(let b): b ? "Yes" : "No"
        case .null: "–"
        case .array(let a): a.map(\.text).joined(separator: ", ")
        case .object: ""
        }
    }
}

/// "api_url" or "apiUrl" becomes "Api url".
func humanize(_ key: String) -> String {
    var out = ""
    for ch in key {
        if ch == "_" { out.append(" ") }
        else if ch.isUppercase, !out.isEmpty { out.append(" "); out.append(Character(ch.lowercased())) }
        else { out.append(ch) }
    }
    return out.prefix(1).uppercased() + out.dropFirst()
}

extension APIClient {
    /// A panel answer as a plain dictionary. Used when a record must be edited and sent back whole.
    func getObject(_ path: String, query: [URLQueryItem] = []) async throws -> [String: Any] {
        let data = try await send("GET", path, query: query)
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError(status: 0, message: "The panel sent something this app version does not understand.")
        }
        return obj
    }
}

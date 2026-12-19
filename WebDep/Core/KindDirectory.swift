import Foundation

/// Which of the four kinds each app is. The limits and uptime lists only say "service"; the
/// shared store knows when a service is a game server.
enum KindDirectory {
    static func kind(of apiKind: String, id: Int, in map: [Int: Kind]) -> Kind {
        if apiKind == "database" { return .database }
        if let k = map[id] { return k }
        return apiKind == "service" ? .service : .website
    }
}


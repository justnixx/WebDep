import Foundation

/// Which of the four kinds each app is. The limits and uptime lists only say "service"; the
/// overview knows when a service is a game server.
@MainActor
enum KindDirectory {
    static func load(_ model: AppModel) async -> [Int: Kind] {
        guard let overview = try? await model.call({ try await $0.get(Overview.self, "/api/overview") }) else { return [:] }
        return Dictionary(uniqueKeysWithValues: overview.projects.map { ($0.id, Kind(project: $0.project)) })
    }

    static func kind(of apiKind: String, id: Int, in map: [Int: Kind]) -> Kind {
        if apiKind == "database" { return .database }
        if let k = map[id] { return k }
        return apiKind == "service" ? .service : .website
    }
}

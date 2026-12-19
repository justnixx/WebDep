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

/// Live running state straight from the apps, which is ahead of the once-a-minute uptime checks.
struct LiveStatus {
    var kinds: [Int: Kind] = [:]
    var appRunning: [Int: Bool] = [:]
    var dbRunning: [Int: Bool] = [:]

    @MainActor
    static func load(_ model: AppModel) async -> LiveStatus {
        var live = LiveStatus()
        if let overview = try? await model.call({ try await $0.get(Overview.self, "/api/overview") }) {
            for p in overview.projects {
                live.kinds[p.id] = Kind(project: p.project)
                live.appRunning[p.id] = p.app.running
            }
        }
        if let dbs = try? await model.call({ try await $0.get([ManagedDB].self, "/api/databases") }) {
            for d in dbs { live.dbRunning[d.id] = d.isRunning }
        }
        return live
    }
}

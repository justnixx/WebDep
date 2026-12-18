import Foundation

struct Overview: Decodable {
    let projects: [OverviewProject]
    let summary: Summary?
    let nodeCount: Int?

    struct Summary: Decodable {
        let runningWorkloadsCount: Int?
        let totalWorkloadsCount: Int?
        let totalManagedMemoryFormatted: String?
        let totalManagedCpu: Double?
        let panelMemoryFormatted: String?
    }
}

struct OverviewProject: Decodable, Identifiable {
    let project: Project
    let app: AppStatus
    var id: Int { project.id }
}

struct Project: Decodable {
    let id: Int
    let name: String
    let slug: String?
    let repoUrl: String?
    let projectKind: String?
    let projectType: String?
    let branch: String?
    let deployedSha: String?
    let domains: [String]?
    let port: Int?
    let appStatus: String?
}

struct AppStatus: Decodable {
    let running: Bool
    let startedAt: Int?
    let cpuPct: Double?
    let memoryFormatted: String?
    let diskFormatted: String?
}

struct LogLine: Decodable, Identifiable, Equatable {
    let id: Int
    let level: String
    let message: String
    /// Milliseconds since 1970.
    let ts: Int

    var date: Date { Date(timeIntervalSince1970: Double(ts) / 1000) }
}

struct BackupItem: Decodable, Identifiable {
    let id: Int
    /// Milliseconds since 1970.
    let ts: Int
    let size: Int
    let note: String
    /// `running`, `complete` or `failed`.
    let status: String
    let error: String?
    let locked: Bool
    let createdBy: String?

    var date: Date { Date(timeIntervalSince1970: Double(ts) / 1000) }
}

struct UptimeResponse: Decodable {
    let targets: [UptimeTarget]
}

struct UptimeTarget: Decodable, Identifiable {
    /// `panel`, `node`, `website`, `service` or `database`.
    let kind: String
    let targetId: Int
    let name: String
    let sub: String
    /// `up`, `down`, `stopped`, `maintenance` or `pending`.
    let state: String
    let uptime24h: Double?
    let uptime7d: Double?
    let uptime30d: Double?
    /// 48 half-hour slots over the last 24 hours, oldest first. Null means no data.
    let bar: [Double?]

    var id: String { "\(kind)-\(targetId)" }

    enum CodingKeys: String, CodingKey {
        case kind, name, sub, state, uptime24h, uptime7d, uptime30d, bar
        case targetId = "id"
    }
}

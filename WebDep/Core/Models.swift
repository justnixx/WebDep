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

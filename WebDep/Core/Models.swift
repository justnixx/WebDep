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

// MARK: - Databases

/// A managed database. The panel also sends the password and connection URLs to privileged
/// accounts; this type deliberately does not decode them, so the app never holds or shows them.
struct ManagedDB: Decodable, Identifiable {
    let id: Int
    let name: String
    let engine: String
    let dbName: String?
    let dbUser: String?
    let port: Int
    let accessMode: String?
    let domain: String?
    let status: String
    let startedAt: Int?
    let linkedProjectName: String?
    let nodeId: Int?
    let createdAt: Int?
    let diskFormatted: String?

    var isRunning: Bool { status == "running" }
}

struct DBBackupList: Decodable {
    let items: [DBBackupItem]
    let limit: Int?
}

struct DBBackupItem: Decodable, Identifiable {
    let id: Int
    let ts: Int
    let size: Int
    let note: String
    let status: String
    let error: String?
    let locked: Bool
    let createdBy: String?
}

struct DBLogs: Decodable {
    let entries: [DBLogEntry]?
}

struct DBLogEntry: Decodable, Identifiable {
    let id: Int
    let ts: Int
    let level: String
    let message: String
}

// MARK: - Admin

struct PanelUser: Decodable, Identifiable {
    let id: Int
    let username: String
    let disabled: Bool
    let isMainAdmin: Bool?
    let totpEnabled: Bool?
    let email: String?
    let displayName: String?
    let role: String?
    let isAdmin: Bool?
    let lastLoginAt: Int?

    var name: String {
        let shown = (displayName ?? "").trimmingCharacters(in: .whitespaces)
        return shown.isEmpty ? username : shown
    }
    var admin: Bool { (isAdmin ?? false) || (isMainAdmin ?? false) || role == "admin" }
}

struct UserSessionList: Decodable {
    let sessions: [UserSession]
}

struct UserSession: Decodable, Identifiable {
    let ref: String
    let createdAt: Int
    let lastActiveAt: Int
    let expiresAt: Int
    let ip: String
    let userAgent: String
    let device: Bool
    var id: String { ref }
}

struct AuditEntry: Decodable, Identifiable {
    let id: Int
    let ts: Int
    let actor: String
    let action: String
    let target: String?
    let detail: String?
    let ip: String?
}

struct ClusterNodeInfo: Decodable, Identifiable {
    let id: Int
    let name: String
    let displayName: String?
    let region: String?
    let status: String
    let isLocal: Bool
    let publicIp: String?
    let nodeVersion: String?
    let metrics: Metrics?
    let projectCount: Int?
    let databaseCount: Int?

    struct Metrics: Decodable {
        let cpuPct: Double?
        let memUsed: Double?
        let memTotal: Double?
        let diskUsed: Double?
        let diskTotal: Double?
        let uptimeS: Double?
    }

    var title: String {
        let shown = (displayName ?? "").trimmingCharacters(in: .whitespaces)
        return shown.isEmpty ? name : shown
    }
}

struct PanelVersion: Decodable {
    let currentVersion: String?
    let remoteVersion: String?
    let hasUpdate: Bool?
    let channel: String?
    let currentIsBeta: Bool?
    let updateInProgress: Bool?
    let readyToRestart: Bool?
    let checkError: String?
}

/// The panel mixes epoch seconds and milliseconds across endpoints.
func epochDate(_ value: Int) -> Date {
    Date(timeIntervalSince1970: value > 100_000_000_000 ? Double(value) / 1000 : Double(value))
}

func formatBytes(_ value: Double?) -> String {
    guard let value, value >= 0 else { return "–" }
    return ByteCountFormatter.string(fromByteCount: Int64(value), countStyle: .file)
}

// MARK: - App management

struct EnvVarItem: Decodable, Identifiable {
    let key: String
    let value: String
    let isSecret: Bool
    var id: String { key }
}

struct RevealedEnv: Decodable {
    let values: [String: String]
}

struct ReleaseItem: Decodable, Identifiable {
    let id: Int
    let sha: String
    let shortSha: String
    let message: String?
    let author: String?
    let status: String
    let buildStatus: String?
    let healthStatus: String?
    let createdAt: Int
    let deployedAt: Int?

    var isCurrent: Bool { status == "active" || status == "live" || status == "current" }
}

/// The few fields of a project the settings screen edits. Limits of 0 mean "unlimited".
struct ProjectSettings: Decodable {
    let id: Int
    let name: String
    let appStatus: String?
    let cpuLimit: Int?
    let memoryLimitMb: Int?
    let diskLimitMb: Int?
    let backupLimit: Int?

    var inMaintenance: Bool { appStatus == "maintenance" }
}

// MARK: - Files and deployments

struct FileList: Decodable {
    let path: String
    let entries: [FileEntry]
}

struct FileEntry: Decodable, Identifiable, Hashable {
    let name: String
    let isDir: Bool
    let size: Int
    let modified: Int
    var id: String { name }
}

struct FileContent: Decodable {
    let path: String
    let content: String
}

struct DeploymentItem: Decodable, Identifiable {
    let id: Int
    let kind: String
    let status: String
    let stage: String?
    let sha: String?
    let trigger: String?
    let actor: String?
    let error: String?
    let startedAt: Int
    let finishedAt: Int?

    var isRunning: Bool { status == "running" || status == "queued" || status == "pending" }
    var failed: Bool { status == "failed" }
}

struct DeploymentDetail: Decodable {
    let deployment: DeploymentItem
    let logs: [DBLogEntry]
}

// MARK: - App tools

struct CommitItem: Decodable, Identifiable {
    let sha: String
    let shortSha: String
    let author: String
    let date: Int
    let message: String
    let live: Bool
    let deployedBefore: Bool
    var id: String { sha }
}

struct DeployKeyReply: Decodable { let publicKey: String }

// MARK: - Access grants

struct AccessView: Decodable {
    let name: String
    let catalog: [String]
    let grantable: [String]
    let users: [AccessUser]
    let candidates: [AccessCandidate]
}

struct AccessUser: Decodable, Identifiable {
    let id: Int
    let username: String
    let displayName: String
    let powers: [String]
    let viaAll: Bool
    let editable: Bool
    var title: String { displayName.isEmpty ? username : displayName }
}

struct AccessCandidate: Decodable, Identifiable {
    let id: Int
    let username: String
    let displayName: String
    var title: String { displayName.isEmpty ? username : displayName }
}

// MARK: - Git connections

struct GitCredential: Decodable, Identifiable {
    let id: Int
    let label: String
    let tokenHint: String
    let githubLogin: String
    let createdAt: Int
    let lastUsedAt: Int?
    let projects: [String]
}

struct GithubRepo: Decodable, Identifiable {
    let fullName: String
    let cloneUrl: String
    let `private`: Bool
    let defaultBranch: String?
    let tokenLabel: String?
    let credentialId: Int?
    var id: String { fullName }
}

// MARK: - Account

struct MeReply: Decodable {
    let user: PanelUser
    let activeSessions: Int?
    let passkeyCount: Int?
}

struct MySessionList: Decodable {
    let sessions: [UserSession]
    let current: String?
}

struct TwoFactorSetup: Decodable {
    let secret: String
    let otpauthUrl: String
}

struct TwoFactorEnabled: Decodable {
    let backupCodes: [String]
}

// MARK: - Cluster and requests

struct EnrollToken: Decodable, Identifiable {
    let id: Int
    let label: String
    let region: String
    let expiresAt: Int
    let usedAt: Int?
    let createdAt: Int
    var used: Bool { usedAt != nil }
}

struct EnrollCreated: Decodable {
    let token: String
    let label: String
    let joinCommand: String
    let serviceCommand: String?
}

struct AccountRequest: Decodable, Identifiable {
    let id: Int
    let email: String
    let username: String
    let displayName: String
    let status: String
    let reason: String?
    let createdAt: Int
    var pending: Bool { status == "pending" }
}

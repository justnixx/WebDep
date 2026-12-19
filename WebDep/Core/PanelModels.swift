import Foundation

struct MonitorReply: Decodable {
    let cpu: Cpu
    let memory: Usage
    let disk: Usage?
    let uptimeS: Double?
    let processes: [Proc]?
    let cache: Cache?
    let system: SystemInfo?

    struct Cpu: Decodable { let pct: Double; let cores: Int }
    struct Usage: Decodable { let total: Double; let used: Double; let free: Double; let pct: Double }
    struct Proc: Decodable, Identifiable { let pid: Int; let name: String; let cpu: Double; let memory: Double; var id: Int { pid } }
    struct Cache: Decodable { let entries: Int?; let hitRatePct: Double?; let hits: Int?; let misses: Int? }
    struct SystemInfo: Decodable { let hostname: String?; let platform: String? }
}

struct NetworkReply: Decodable {
    let inboundBps: Double
    let outboundBps: Double
    let totalRxBytes: Double?
    let totalTxBytes: Double?
    let history: [Point]?

    struct Point: Decodable { let inboundBps: Double; let outboundBps: Double; let ts: Double }
}

struct LimitsReply: Decodable {
    let limits: [Row]
    let enforcement: Enforcement?
    let isolation: Isolation?

    struct Row: Decodable, Identifiable {
        let kind: String
        let id: Int
        let name: String
        let port: Int?
        let cpu: Double?
        let memoryMb: Double?
        let diskMb: Double?
        let backups: Double?
        var key: String { "\(kind)-\(id)" }
    }

    struct Enforcement: Decodable { let method: String?; let works: Bool?; let reason: String? }
    struct Isolation: Decodable { let active: Bool?; let reason: String?; let requested: Bool? }
}

struct WebServerStatus: Decodable {
    let active: Bool?
    let installed: Bool?
    let running: Bool?
    let version: String?
}

struct UpdateStatusReply: Decodable {
    let status: String
    let step: String
    let progress: Double?
    let logs: [String]?
    let error: String?
    let startedAt: Double?
    let finishedAt: Double?
}

struct LimitEventsReply: Decodable {
    let events: [Event]

    struct Event: Decodable, Identifiable {
        let id: Int
        let ts: Double?
        let kind: String?
        let appName: String?
        let limitKind: String?
        let message: String?
        let stopped: Bool?
    }
}

func formatRate(_ bytesPerSecond: Double) -> (value: String, unit: String) {
    let units = ["B/s", "KB/s", "MB/s", "GB/s"]
    var v = max(0, bytesPerSecond), i = 0
    while v >= 1000 && i < units.count - 1 { v /= 1000; i += 1 }
    return (v < 10 && i > 0 ? String(format: "%.1f", v) : String(format: "%.0f", v), units[i])
}

func formatDuration(_ seconds: Double) -> String {
    let s = Int(seconds), d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60
    if d > 0 { return "\(d)d \(h)h" }
    if h > 0 { return "\(h)h \(m)m" }
    return "\(m)m"
}

/// Live usage of one app or database (`/api/projects/:id/usage`, `/api/databases/:id/usage`).
struct UsageReply: Decodable {
    let running: Bool?
    let cpu: Cpu
    let ram: Ram
    let disk: Disk
    let network: NetworkReply

    struct Cpu: Decodable { let percent: Double }
    struct Ram: Decodable { let bytes: Double; let formatted: String; let percentOfHost: Double? }
    struct Disk: Decodable { let bytes: Double; let formatted: String }
}

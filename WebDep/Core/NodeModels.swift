import Foundation

struct NodePortsReply: Decodable {
    let pool: Pool
    let firewallManaged: Bool?
    let firewallNote: String?

    struct Pool: Decodable {
        let portMin: Int?
        let portMax: Int?
        let ports: [PoolPort]
        let firewall: Firewall?
    }

    struct Firewall: Decodable {
        let state: String
        let error: String?
    }

    struct PoolPort: Decodable, Identifiable {
        let port: Int
        let open: Bool
        let `public`: Bool
        let manual: Bool
        let inPool: Bool
        let usedBy: User?
        var id: Int { port }

        struct User: Decodable {
            let kind: String
            let name: String
            let role: String
            let running: Bool
        }
    }
}

struct NodeIPsReply: Decodable {
    let ips: [NodeIP]

    struct NodeIP: Decodable, Identifiable {
        let id: Int
        let ip: String
        let label: String
        let apps: [AppRef]
    }

    struct AppRef: Decodable, Identifiable {
        let id: Int
        let name: String
    }
}

struct ModulesReply: Decodable {
    let catalog: [Entry]
    let nodes: [NodeView]
    let customModules: [CustomModule]

    struct Entry: Decodable, Identifiable {
        let id: String
        let name: String
        let category: String
        let required: Bool
        let description: String
        let languages: [String]
    }

    struct NodeView: Decodable, Identifiable {
        let nodeId: Int
        let name: String
        let status: String
        let isLocal: Bool
        let os: String
        let packageManager: String
        let installedCount: Int
        let totalCount: Int
        let requiredMissingCount: Int
        let modules: [Status]
        var id: Int { nodeId }
    }

    struct Status: Decodable, Identifiable {
        let id: String
        let installed: Bool
        let version: String?
        let updateAvailable: String?
        let details: String?
    }
}

struct CustomModule: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String
    let command: String
    let versionArgs: [String]
    let packages: [String: [String]]
}

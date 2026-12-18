import Foundation

#if DEBUG
/// Debug-only: launch with `-demo` and the app talks to canned data instead of a panel, so every
/// screen can be checked in the simulator without credentials. Not compiled into release builds.
enum DemoMode {
    static var isOn: Bool { CommandLine.arguments.contains("-demo") }
}

final class DemoURLProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { DemoMode.isOn }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let path = request.url?.path ?? ""
        let (status, body) = Self.response(for: request.httpMethod ?? "GET", path: path)
        let resp = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static let now = Int(Date().timeIntervalSince1970 * 1000)

    static func response(for method: String, path: String) -> (Int, String) {
        if method != "GET" { return (200, #"{"ok":true}"#) }
        let n = now
        switch path {
        case "/api/overview":
            return (200, """
            {"summary":{"runningWorkloadsCount":3,"totalWorkloadsCount":4,"totalManagedMemoryFormatted":"612 MB","totalManagedCpu":7.4},"nodeCount":1,
             "projects":[
              {"project":{"id":1,"name":"Storefront","projectKind":"website","projectType":"node","branch":"main","deployedSha":"a1b2c3d4e5f6","domains":["shop.example.com"],"port":3001,"repoUrl":"https://github.com/acme/shop","appStatus":"running"},"app":{"running":true,"startedAt":\(n - 86_400_000),"cpuPct":3.2,"memoryFormatted":"212 MB","diskFormatted":"1.4 GB"}},
              {"project":{"id":2,"name":"Docs","projectKind":"website","projectType":"static","branch":"main","domains":["docs.example.com"],"appStatus":"running"},"app":{"running":true,"cpuPct":0.4,"memoryFormatted":"38 MB","diskFormatted":"220 MB"}},
              {"project":{"id":3,"name":"Worker","projectKind":"service","projectType":"python","appStatus":"stopped"},"app":{"running":false}}]}
            """)
        case "/api/uptime":
            let bar = (0..<48).map { $0 == 20 ? "92.5" : "100" }.joined(separator: ",")
            return (200, """
            {"targets":[{"kind":"panel","id":1,"name":"Panel","sub":"dev.example.com","state":"up","uptime24h":100,"uptime7d":99.98,"uptime30d":99.95,"bar":[\(bar)]},
            {"kind":"website","id":1,"name":"Storefront","sub":"shop.example.com","state":"up","uptime24h":99.7,"uptime7d":99.9,"uptime30d":99.8,"bar":[\(bar)]},
            {"kind":"database","id":1,"name":"shop-db","sub":"postgres","state":"down","uptime24h":88.2,"uptime7d":97.0,"uptime30d":98.1,"bar":[\(bar)]}]}
            """)
        case "/api/databases":
            return (200, """
            [{"id":1,"name":"shop-db","engine":"postgres","dbName":"shop","dbUser":"shop","port":5432,"status":"running","accessMode":"private","domain":"db.example.com","startedAt":\(n - 3_600_000),"linkedProjectName":"Storefront","diskFormatted":"84 MB"},
             {"id":2,"name":"cache","engine":"redis","port":6379,"status":"stopped","diskFormatted":"2 MB"}]
            """)
        case "/api/databases/1/backups":
            return (200, #"{"items":[{"id":1,"ts":\#(n - 7_200_000),"size":4200000,"note":"Nightly","status":"complete","error":"","locked":true,"createdBy":"admin"}],"limit":5}"#)
        case "/api/databases/1/logs":
            return (200, #"{"entries":[{"id":1,"ts":\#(n),"level":"info","message":"database system is ready to accept connections"},{"id":2,"ts":\#(n),"level":"warn","message":"checkpoints are occurring too frequently"}]}"#)
        case "/api/users":
            return (200, #"[{"id":1,"username":"admin","disabled":false,"isMainAdmin":true,"totpEnabled":true,"displayName":"Site Admin","role":"admin","isAdmin":true,"lastLoginAt":\#(n)},{"id":2,"username":"dev","disabled":false,"totpEnabled":false,"displayName":"","role":"user","lastLoginAt":\#(n - 86_400_000)}]"#)
        case "/api/users/1/sessions", "/api/users/2/sessions":
            return (200, #"{"sessions":[{"ref":"a1","createdAt":\#(n/1000),"lastActiveAt":\#(n/1000),"expiresAt":\#(n/1000 + 86400),"ip":"203.0.113.7","userAgent":"WebDep-iOS","device":true},{"ref":"b2","createdAt":\#(n/1000),"lastActiveAt":\#(n/1000 - 600),"expiresAt":\#(n/1000 + 86400),"ip":"198.51.100.4","userAgent":"Safari on macOS","device":false}]}"#)
        case "/api/audit":
            return (200, #"[{"id":3,"ts":\#(n),"actor":"admin","action":"app.restart","target":"Storefront","detail":"Restarted the app","ip":"203.0.113.7"},{"id":2,"ts":\#(n - 3_600_000),"actor":"dev","action":"env.set","target":"Storefront","detail":"Saved environment variable 'API_URL'"}]"#)
        case "/api/cluster/nodes":
            return (200, #"[{"id":1,"name":"local","displayName":"Main server","region":"eu-west","status":"online","isLocal":true,"publicIp":"203.0.113.10","nodeVersion":"3.6.24","metrics":{"cpuPct":18,"memUsed":3200000000,"memTotal":8000000000,"diskUsed":42000000000,"diskTotal":80000000000,"uptimeS":86400},"projectCount":4,"databaseCount":2}]"#)
        case "/api/system/version":
            return (200, #"{"current_version":"3.6.24-beta.4","remote_version":"3.6.24-beta.4","has_update":false,"channel":"beta","current_is_beta":true}"#)
        case "/api/projects/1/files":
            return (200, #"{"path":"","entries":[{"name":"src","is_dir":true,"size":0,"modified":1},{"name":"package.json","is_dir":false,"size":812,"modified":2},{"name":"server.js","is_dir":false,"size":5120,"modified":3}]}"#)
        case "/api/projects/1/files/content":
            return (200, #"{"path":"server.js","content":"const http = require('http');\nhttp.createServer((_, res) => res.end('ok')).listen(3001);\n"}"#)
        case "/api/projects/1/env":
            return (200, #"[{"key":"API_URL","value":"https://api.example.com","is_secret":false},{"key":"STRIPE_KEY","value":"••••••••","is_secret":true}]"#)
        case "/api/projects/1/releases":
            return (200, #"[{"id":2,"project_id":1,"sha":"a1b2c3d4e5f6","short_sha":"a1b2c3d","message":"Fix checkout total","author":"dev","status":"active","build_status":"success","health_status":"ok","created_at":\#(n)},{"id":1,"project_id":1,"sha":"9f8e7d6c5b4a","short_sha":"9f8e7d6","message":"Initial release","author":"dev","status":"archived","created_at":\#(n - 86_400_000)}]"#)
        case "/api/deployments":
            return (200, #"[{"id":9,"kind":"deploy","status":"success","stage":"done","sha":"a1b2c3d4","trigger":"manual","actor":"admin","started_at":\#(n - 600_000)},{"id":8,"kind":"rollback","status":"failed","error":"health check failed","started_at":\#(n - 7_200_000)}]"#)
        case "/api/projects/1/backups":
            return (200, #"[{"id":1,"ts":\#(n - 7_200_000),"size":18000000,"note":"Before release","status":"complete","error":"","locked":false,"createdBy":"admin"}]"#)
        case "/api/projects/1":
            return (200, #"{"id":1,"name":"Storefront","app_status":"running","cpu_limit":0,"memory_limit_mb":512,"disk_limit_mb":0,"backup_limit":5}"#)
        default:
            return (404, #"{"error":"Not found in demo mode"}"#)
        }
    }
}
#endif

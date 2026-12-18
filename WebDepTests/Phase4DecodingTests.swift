import XCTest
@testable import WebDep

final class Phase4DecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONCoding.decoder.decode(T.self, from: Data(json.utf8))
    }

    func testDatabaseDecodesWithoutKeepingSecrets() throws {
        let json = """
        [{"id":3,"name":"shop","engine":"postgres","dbName":"shop","dbUser":"u","dbPassword":"hunter2",
          "port":5432,"status":"running","internalUrl":"postgres://u:hunter2@h/shop","diskFormatted":"12 MB"}]
        """
        let list = try decode([ManagedDB].self, json)
        XCTAssertEqual(list.first?.name, "shop")
        XCTAssertTrue(list[0].isRunning)
        // The type has no password or URL properties at all.
        let text = String(describing: list[0])
        XCTAssertFalse(text.contains("hunter2"))
    }

    func testDatabaseBackupsAndLogs() throws {
        let backups = try decode(DBBackupList.self, """
        {"items":[{"id":1,"ts":1700000000000,"size":10,"note":"n","status":"complete","error":"","locked":false,"createdBy":"a"}],"limit":5}
        """)
        XCTAssertEqual(backups.items.count, 1)
        let logs = try decode(DBLogs.self, """
        {"entries":[{"id":1,"ts":1700000000000,"level":"error","channel":"postgres","message":"boom"}],"logs":"x"}
        """)
        XCTAssertEqual(logs.entries?.first?.message, "boom")
    }

    func testUsersSessionsAndAudit() throws {
        let users = try decode([PanelUser].self, """
        [{"id":1,"username":"root","disabled":false,"isMainAdmin":true,"totpEnabled":true,"displayName":"","role":"admin","isAdmin":true,"lastLoginAt":1700000000000,"access":{}}]
        """)
        XCTAssertTrue(users[0].admin)
        XCTAssertEqual(users[0].name, "root")
        let sessions = try decode(UserSessionList.self, """
        {"sessions":[{"ref":"abc","createdAt":1,"lastActiveAt":2,"expiresAt":3,"ip":"1.2.3.4","userAgent":"WebDep-iOS","device":true}]}
        """)
        XCTAssertEqual(sessions.sessions[0].id, "abc")
        let audit = try decode([AuditEntry].self, """
        [{"id":9,"projectId":null,"ts":1700000000000,"actor":"root","action":"system.restart","target":"platform","detail":null,"ip":null}]
        """)
        XCTAssertEqual(audit[0].action, "system.restart")
    }

    func testNodesAndVersion() throws {
        let nodes = try decode([ClusterNodeInfo].self, """
        [{"id":1,"name":"local","displayName":"","region":"","tags":[],"status":"online","isLocal":true,"publicIp":"1.1.1.1",
          "nodeVersion":"3.6.24","metrics":{"cpuPct":12.5,"memUsed":1000,"memTotal":2000,"diskUsed":1,"diskTotal":2,"uptimeS":5},
          "projectCount":2,"databaseCount":1}]
        """)
        XCTAssertEqual(nodes[0].title, "local")
        XCTAssertEqual(nodes[0].metrics?.memTotal, 2000)
        let v = try decode(PanelVersion.self, """
        {"current_version":"3.6.24-beta.1","remote_version":"3.6.24-beta.2","has_update":true,"channel":"beta"}
        """)
        XCTAssertEqual(v.currentVersion, "3.6.24-beta.1")
        XCTAssertEqual(v.hasUpdate, true)
    }

    func testEpochDateAcceptsSecondsAndMilliseconds() {
        XCTAssertEqual(epochDate(1_700_000_000).timeIntervalSince1970, 1_700_000_000)
        XCTAssertEqual(epochDate(1_700_000_000_000).timeIntervalSince1970, 1_700_000_000)
    }
}

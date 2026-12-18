import XCTest
@testable import WebDep

final class ServerURLTests: XCTestCase {
    func testAddsHttpsAndStripsPath() {
        XCTAssertEqual(ServerURL.normalize("panel.example.com")?.absoluteString, "https://panel.example.com")
        XCTAssertEqual(ServerURL.normalize(" https://panel.example.com/some/path?x=1 ")?.absoluteString, "https://panel.example.com")
    }

    func testPlainHttpOnlyOnTheLocalNetwork() {
        XCTAssertNil(ServerURL.normalize("http://panel.example.com"))
        XCTAssertNotNil(ServerURL.normalize("http://192.168.1.20:3000"))
        XCTAssertNotNil(ServerURL.normalize("http://nas.local:3000"))
        XCTAssertNil(ServerURL.normalize("http://8.8.8.8"))
    }

    func testRejectsEmpty() {
        XCTAssertNil(ServerURL.normalize("   "))
    }
}

final class SSETests: XCTestCase {
    func testFieldParsing() {
        XCTAssertEqual(SSE.field("data", in: "data: [1]"), "[1]")
        XCTAssertEqual(SSE.field("data", in: "data:[1]"), "[1]")
        XCTAssertEqual(SSE.field("event", in: "event: revoked"), "revoked")
        XCTAssertNil(SSE.field("data", in: ": keep-alive"))
    }
}

final class DecodingTests: XCTestCase {
    func testOverviewDecodes() throws {
        let json = """
        {"projects":[{"project":{"id":3,"name":"Blog","slug":"blog","project_kind":"web","app_status":"running","domains":["blog.example.com"]},
         "app":{"running":true,"cpuPct":1.5,"memoryFormatted":"80.0 MB"}}],
         "summary":{"runningWorkloadsCount":1,"totalWorkloadsCount":2},"nodeCount":1}
        """
        let o = try JSONCoding.decoder.decode(Overview.self, from: Data(json.utf8))
        XCTAssertEqual(o.projects.first?.project.name, "Blog")
        XCTAssertEqual(o.projects.first?.project.projectKind, "web")
        XCTAssertEqual(o.projects.first?.app.memoryFormatted, "80.0 MB")
        XCTAssertEqual(o.summary?.totalWorkloadsCount, 2)
    }
}

final class Phase3DecodingTests: XCTestCase {
    func testUptimeDecodes() throws {
        let json = """
        {"computedAt":1,"intervalS":60,"targets":[{"kind":"website","id":7,"name":"Blog","sub":"node","nodeId":null,
         "state":"up","detail":"","latencyMs":12,"lastCheckedAt":1,"uptime24h":99.5,"uptime7d":null,"uptime30d":100.0,
         "bar":[100.0,null,50.0]}]}
        """
        let r = try JSONCoding.decoder.decode(UptimeResponse.self, from: Data(json.utf8))
        XCTAssertEqual(r.targets.first?.id, "website-7")
        XCTAssertEqual(r.targets.first?.uptime24h, 99.5)
        XCTAssertNil(r.targets.first?.uptime7d)
        XCTAssertEqual(r.targets.first?.bar.count, 3)
        XCTAssertNil(r.targets[0].bar[1])
    }

    func testBackupDecodes() throws {
        let json = """
        [{"id":4,"ts":1700000000000,"kind":"full-snapshot","size":2048,"note":"Manual","status":"complete",
          "error":"","locked":true,"createdBy":"admin","format":"archive","fileCount":3}]
        """
        let list = try JSONCoding.decoder.decode([BackupItem].self, from: Data(json.utf8))
        XCTAssertEqual(list.first?.status, "complete")
        XCTAssertTrue(list.first?.locked ?? false)
    }

    func testGuardedActions() {
        XCTAssertTrue(AppAction.stop.isGuarded)
        XCTAssertTrue(AppAction.deploy.isGuarded)
        XCTAssertFalse(AppAction.start.isGuarded)
        XCTAssertFalse(AppAction.backup.isGuarded)
    }
}

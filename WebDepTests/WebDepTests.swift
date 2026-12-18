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

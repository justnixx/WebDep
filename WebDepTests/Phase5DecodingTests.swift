import XCTest
@testable import WebDep

final class Phase5DecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONCoding.decoder.decode(T.self, from: Data(json.utf8))
    }

    func testEnvVarsAndReveal() throws {
        let vars = try decode([EnvVarItem].self, """
        [{"key":"API_URL","value":"https://x","is_secret":false},{"key":"TOKEN","value":"••••","is_secret":true}]
        """)
        XCTAssertEqual(vars.count, 2)
        XCTAssertTrue(vars[1].isSecret)
        let revealed = try decode(RevealedEnv.self, #"{"values":{"TOKEN":"abc"}}"#)
        XCTAssertEqual(revealed.values["TOKEN"], "abc")
    }

    func testReleasesDecode() throws {
        let list = try decode([ReleaseItem].self, """
        [{"id":4,"project_id":1,"sha":"abcdef123456","short_sha":"abcdef1","message":"fix","author":"a","committed_at":1,
          "dir":"/x","status":"active","build_status":"success","health_status":"ok","deployment_id":9,"created_at":1700000000000,"deployed_at":1700000001000}]
        """)
        XCTAssertEqual(list[0].shortSha, "abcdef1")
        XCTAssertTrue(list[0].isCurrent)
    }

    func testProjectSettingsAndLimits() throws {
        let s = try decode(ProjectSettings.self, """
        {"id":2,"name":"site","app_status":"maintenance","cpu_limit":50,"memory_limit_mb":256,"disk_limit_mb":0,"backup_limit":3,"other":1}
        """)
        XCTAssertTrue(s.inMaintenance)
        XCTAssertEqual(s.memoryLimitMb, 256)
    }

    func testJSONBodiesCanCarryNumbersAndBooleans() throws {
        let client = APIClient(baseURL: URL(string: "https://panel.example.com")!, token: "t")
        let req = try client.makeRequest("PUT", "/api/projects/1/limits", body: ["cpu": 50, "enabled": true, "key": "K"])
        let obj = try JSONSerialization.jsonObject(with: req.httpBody ?? Data()) as? [String: Any]
        XCTAssertEqual(obj?["cpu"] as? Int, 50)
        XCTAssertEqual(obj?["enabled"] as? Bool, true)
        XCTAssertEqual(obj?["key"] as? String, "K")
        XCTAssertEqual(req.value(forHTTPHeaderField: "Authorization"), "Bearer t")
    }
}

final class Phase6DecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONCoding.decoder.decode(T.self, from: Data(json.utf8))
    }

    func testFileListAndContent() throws {
        let list = try decode(FileList.self, #"{"path":"src","entries":[{"name":"app","is_dir":true,"size":0,"modified":1},{"name":"a.js","is_dir":false,"size":12,"modified":2}]}"#)
        XCTAssertEqual(list.entries.count, 2)
        XCTAssertTrue(list.entries[0].isDir)
        let file = try decode(FileContent.self, #"{"path":"a.js","content":"x"}"#)
        XCTAssertEqual(file.content, "x")
    }

    func testDeployments() throws {
        let items = try decode([DeploymentItem].self, """
        [{"id":7,"project_id":1,"kind":"deploy","status":"failed","stage":"build","sha":"abc","trigger":"manual","actor":"a","error":"boom","started_at":1700000000000,"finished_at":null}]
        """)
        XCTAssertTrue(items[0].failed)
        XCTAssertFalse(items[0].isRunning)
        let detail = try decode(DeploymentDetail.self, """
        {"deployment":{"id":7,"kind":"deploy","status":"running","started_at":1},"logs":[{"id":1,"ts":1,"level":"info","message":"hi"}]}
        """)
        XCTAssertTrue(detail.deployment.isRunning)
        XCTAssertEqual(detail.logs.count, 1)
    }
}

import XCTest
@testable import WebDep

final class Phase7DecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONCoding.decoder.decode(T.self, from: Data(json.utf8))
    }

    func testCommitsAndDeployKey() throws {
        let commits = try decode([CommitItem].self, #"[{"sha":"abcdef","shortSha":"abcdef","author":"a","date":1700000000,"message":"m","live":true,"deployedBefore":false}]"#)
        XCTAssertTrue(commits[0].live)
        XCTAssertEqual(try decode(DeployKeyReply.self, #"{"publicKey":"ssh-ed25519 AAA"}"#).publicKey, "ssh-ed25519 AAA")
    }

    func testAccessAndGit() throws {
        let view = try decode(AccessView.self, """
        {"scope":"project","id":1,"name":"Shop","kind":"website","catalog":["deploy","env"],"grantable":["deploy"],
         "users":[{"id":2,"username":"dev","displayName":"","email":"","powers":["deploy"],"viaAll":false,"editable":true}],
         "candidates":[{"id":3,"username":"new","displayName":"New Person"}]}
        """)
        XCTAssertEqual(view.users[0].title, "dev")
        XCTAssertEqual(view.candidates[0].title, "New Person")
        let creds = try decode([GitCredential].self, #"[{"id":1,"label":"main","token_hint":"…abcd","github_login":"me","created_at":1,"last_used_at":null,"projects":["Shop"]}]"#)
        XCTAssertEqual(creds[0].githubLogin, "me")
        let repos = try decode([GithubRepo].self, #"[{"full_name":"a/b","clone_url":"https://github.com/a/b.git","private":true,"default_branch":"main","credential_id":1}]"#)
        XCTAssertTrue(repos[0].private)
    }

    func testJSONValueAndHumanize() throws {
        let v = try decode(JSONValue.self, #"{"cpu":{"percent":1.5},"ok":true,"name":"x","list":[1,2]}"#)
        guard case .object(let o) = v else { return XCTFail("object expected") }
        XCTAssertEqual(o["ok"]?.text, "Yes")
        XCTAssertEqual(o["list"]?.text, "1, 2")
        XCTAssertEqual(humanize("api_url"), "Api url")
        XCTAssertEqual(humanize("diskUsed"), "Disk used")
    }
}

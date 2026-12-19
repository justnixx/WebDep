import XCTest
@testable import WebDep

final class Phase8DecodingTests: XCTestCase {
    func testNodePorts() throws {
        let json = #"{"pool":{"nodeId":1,"portMin":8000,"portMax":8010,"ports":[{"port":8000,"open":true,"public":false,"manual":false,"inPool":true,"usedBy":{"kind":"website","id":3,"name":"blog","role":"main","running":true}}],"firewall":{"state":"ok","error":null,"syncedAt":1}},"firewallManaged":true,"firewallNote":null}"#
        let r = try JSONCoding.decoder.decode(NodePortsReply.self, from: Data(json.utf8))
        XCTAssertEqual(r.pool.ports.first?.usedBy?.name, "blog")
        XCTAssertEqual(r.pool.portMax, 8010)
    }

    func testNodeIPs() throws {
        let json = #"{"ips":[{"id":2,"ip":"203.0.113.9","label":"extra","apps":[{"id":1,"name":"site"}]}]}"#
        let r = try JSONCoding.decoder.decode(NodeIPsReply.self, from: Data(json.utf8))
        XCTAssertEqual(r.ips.first?.apps.first?.name, "site")
    }

    func testModules() throws {
        let json = #"{"catalog":[{"id":"git","name":"Git","category":"tools","required":true,"description":"VCS","languages":[]}],"nodes":[{"nodeId":1,"name":"core","region":null,"status":"online","isLocal":true,"os":"linux","arch":"arm64","packageManager":"apt-get","installedCount":1,"totalCount":1,"requiredMissing":[],"requiredMissingCount":0,"allRequiredReady":true,"modules":[{"id":"git","installed":true,"version":"2.4","binaryPath":"/usr/bin/git","details":"","updateAvailable":"2.5"}],"lastSeenAt":1}],"customModules":[{"id":"ffmpeg","name":"ffmpeg","description":"","command":"ffmpeg","versionArgs":["--version"],"packages":{"apt":["ffmpeg"]}}]}"#
        let r = try JSONCoding.decoder.decode(ModulesReply.self, from: Data(json.utf8))
        XCTAssertEqual(r.nodes.first?.modules.first?.updateAvailable, "2.5")
        XCTAssertEqual(r.customModules.first?.packages["apt"], ["ffmpeg"])
    }

    func testDispositionFileName() {
        XCTAssertEqual(APIClient.fileName(from: "attachment; filename=\"a b.tar.gz\""), "a b.tar.gz")
        XCTAssertNil(APIClient.fileName(from: nil))
    }
}

final class ResetLinkTests: XCTestCase {
    func testParse() {
        let r = ResetPasswordView.parse("https://panel.example.com/?reset=abc123")
        XCTAssertEqual(r?.token, "abc123")
        XCTAssertEqual(r?.server.host, "panel.example.com")
        XCTAssertNil(ResetPasswordView.parse("https://panel.example.com/"))
        XCTAssertNil(ResetPasswordView.parse("nonsense"))
    }
}

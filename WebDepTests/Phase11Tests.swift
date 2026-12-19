import XCTest
@testable import WebDep

final class Phase11Tests: XCTestCase {
    func testChallengeIsSha256OfVerifier() {
        // SHA-256("abc") = ba7816bf 8f01cfea 414140de 5dae2223 b00361a3 96177a9c b410ff61 f20015ad
        let hex = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        var bytes = Data()
        var i = hex.startIndex
        while i < hex.endIndex { let j = hex.index(i, offsetBy: 2); bytes.append(UInt8(hex[i..<j], radix: 16)!); i = j }
        XCTAssertEqual(WebPairing.challenge(for: "abc"), WebPairing.base64URL(bytes))
        XCTAssertEqual(WebPairing.challenge(for: "abc").count, 43)
    }

    func testRandomValuesAreUrlSafeAndDifferent() {
        let a = WebPairing.randomURLSafe(bytes: 32), b = WebPairing.randomURLSafe(bytes: 32)
        XCTAssertNotEqual(a, b)
        XCTAssertEqual(a.count, 43)
        XCTAssertNil(a.rangeOfCharacter(from: CharacterSet(charactersIn: "+/=")))
    }

    func testCallbackParsing() {
        let ok = URL(string: "webdep://paired?code=abc123&state=xyz")!
        XCTAssertEqual(WebPairing.code(from: ok, expecting: "xyz"), "abc123")
        XCTAssertNil(WebPairing.code(from: ok, expecting: "other"), "a wrong state is refused")
        XCTAssertNil(WebPairing.code(from: URL(string: "webdep://cancelled")!, expecting: "xyz"))
        XCTAssertNil(WebPairing.code(from: URL(string: "https://paired?code=a&state=xyz")!, expecting: "xyz"))
    }

    func testPageURL() {
        let url = WebPairing.pageURL(server: URL(string: "https://panel.example.com")!, challenge: "c", state: "s", name: "Nixx's iPhone")
        XCTAssertEqual(url?.path, "/app-pair.html")
        XCTAssertTrue(url?.query?.contains("challenge=c") ?? false)
    }
}

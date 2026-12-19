import XCTest
@testable import WebDep

final class PanelRegistryTests: XCTestCase {
    private let a = URL(string: "https://panel.example.com")!
    private let b = URL(string: "https://home.example.org")!

    func testUpsertAddsThenFindsTheSamePanel() {
        var r = PanelRegistry()
        let first = r.upsert(url: a)
        XCTAssertEqual(first.name, "panel.example.com")
        let again = r.upsert(url: URL(string: "https://PANEL.example.com/")!)
        XCTAssertEqual(again.id, first.id, "same address, same panel")
        XCTAssertEqual(r.panels.count, 1)
        _ = r.upsert(url: b)
        XCTAssertEqual(r.panels.count, 2)
        XCTAssertEqual(r.active?.url, b.absoluteString, "the newest panel opens")
    }

    func testRemovingTheOpenPanelOpensAnother() {
        var r = PanelRegistry()
        let p1 = r.upsert(url: a), p2 = r.upsert(url: b)
        XCTAssertEqual(r.activeID, p2.id)
        r.remove(p2.id)
        XCTAssertEqual(r.activeID, p1.id)
        r.remove(p1.id)
        XCTAssertNil(r.activeID)
        XCTAssertTrue(r.panels.isEmpty)
    }

    func testRemovingAnotherPanelKeepsTheOpenOne() {
        var r = PanelRegistry()
        let p1 = r.upsert(url: a), p2 = r.upsert(url: b)
        r.remove(p1.id)
        XCTAssertEqual(r.activeID, p2.id)
    }

    func testRename() {
        var r = PanelRegistry()
        let p = r.upsert(url: a)
        r.rename(p.id, to: "  Work  ")
        XCTAssertEqual(r.active?.name, "Work")
        r.rename(p.id, to: "   ")
        XCTAssertEqual(r.active?.name, "Work", "an empty name is ignored")
    }

    func testNewPanelsGetDifferentIconsAndOldDataStillLoads() throws {
        var r = PanelRegistry()
        let p1 = r.upsert(url: a), p2 = r.upsert(url: b)
        XCTAssertNotEqual(p1.icon, p2.icon)
        // A panel saved before icons existed has no icon or last-opened date.
        let old = #"{"id":"x","name":"Old","url":"https://old.example.com"}"#
        let decoded = try JSONDecoder().decode(PanelProfile.self, from: Data(old.utf8))
        XCTAssertEqual(decoded.icon, PanelRegistry.icons[0])
        XCTAssertNil(decoded.lastOpened)
    }

    func testTouchAndSetIcon() {
        var r = PanelRegistry()
        let p = r.upsert(url: a)
        let when = Date(timeIntervalSince1970: 1_000)
        r.touch(p.id, at: when)
        XCTAssertEqual(r.active?.lastOpened, when)
        r.setIcon(p.id, "cloud.fill")
        XCTAssertEqual(r.active?.icon, "cloud.fill")
        r.setIcon(p.id, "not-an-allowed-icon")
        XCTAssertEqual(r.active?.icon, "cloud.fill", "only the fixed icons are accepted")
    }

    func testRegistryRoundTripsThroughJSON() throws {
        var r = PanelRegistry()
        r.upsert(url: a); r.upsert(url: b)
        let back = try JSONDecoder().decode(PanelRegistry.self, from: JSONEncoder().encode(r))
        XCTAssertEqual(back, r)
    }

    @MainActor
    func testTheOldSingleSignInMovesIntoTheFirstPanel() throws {
        let defaults = UserDefaults.standard
        let savedRegistry = defaults.data(forKey: AppModel.registryKey)
        let savedLegacyURL = defaults.string(forKey: AppModel.legacyServerKey)
        let savedLegacyToken = Keychain.load(account: AppModel.legacyTokenAccount)
        defer {
            defaults.set(savedRegistry, forKey: AppModel.registryKey)
            defaults.set(savedLegacyURL, forKey: AppModel.legacyServerKey)
            if let t = savedLegacyToken { Keychain.save(t, account: AppModel.legacyTokenAccount) } else { Keychain.delete(account: AppModel.legacyTokenAccount) }
        }
        defaults.removeObject(forKey: AppModel.registryKey)
        defaults.set("https://old.example.com", forKey: AppModel.legacyServerKey)
        Keychain.save("old-token", account: AppModel.legacyTokenAccount)

        let r = AppModel.loadRegistry()
        let panel = try XCTUnwrap(r.active)
        XCTAssertEqual(panel.url, "https://old.example.com")
        XCTAssertEqual(Keychain.load(account: AppModel.account(panel.id)), "old-token")
        XCTAssertNil(Keychain.load(account: AppModel.legacyTokenAccount))
        XCTAssertNil(defaults.string(forKey: AppModel.legacyServerKey))
        Keychain.delete(account: AppModel.account(panel.id))
    }
}

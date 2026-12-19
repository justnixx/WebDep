import XCTest
@testable import WebDep

final class Phase10Tests: XCTestCase {
    func testPaperCommands() {
        let g = GameCatalog.all.first { $0.id == "minecraft-paper" }!
        let b = g.build(["EULA": "1", "MEMORY": "2048", "MC_VERSION": "1.21.4"])
        XCTAssertTrue(b.install.contains("eula=true"))
        XCTAssertTrue(b.install.contains("v=\"1.21.4\""))
        XCTAssertTrue(b.start.contains("-Xmx2048M"))
        XCTAssertTrue(b.start.hasSuffix("--port {{PORT}}"))
    }

    func testValuesAreCleaned() {
        let g = GameCatalog.all.first { $0.id == "valheim" }!
        let b = g.build(["SERVER_NAME": "a\"; rm -rf /; \"b", "WORLD": "w", "PASSWORD": "secret"])
        XCTAssertFalse(b.start.contains("rm -rf /;"))
        XCTAssertTrue(b.start.contains("{{PORT}}"))
    }

    func testCatalogShape() {
        XCTAssertEqual(GameCatalog.categories.first, "All")
        XCTAssertTrue(GameCatalog.categories.contains("Steam"))
        XCTAssertEqual(Set(GameCatalog.all.map(\.id)).count, GameCatalog.all.count)
    }

    func testSlugs() {
        XCTAssertEqual(slugify("My Cool Site!"), "my-cool-site")
        XCTAssertEqual(DatabaseCreateSheet.dbSlug("1st Orders"), "db_1st_orders")
    }
}

import XCTest
@testable import WebDep

final class Phase9DecodingTests: XCTestCase {
    func testMonitor() throws {
        let json = #"{"cpu":{"pct":1,"cores":2},"memory":{"total":12503683072,"used":1361276928,"free":8849641472,"pct":11},"disk":{"total":206900281344,"used":7467720704,"free":199432560640,"pct":4},"uptime_s":670911,"processes":[{"pid":7,"name":"caddy","cpu":0.5,"memory":5000000}],"cache":{"entries":0,"hit_rate_pct":6.7,"hits":10,"invalidations":2,"misses":139},"system":{"hostname":"h","platform":"linux (aarch64)"}}"#
        let r = try JSONCoding.decoder.decode(MonitorReply.self, from: Data(json.utf8))
        XCTAssertEqual(r.cpu.cores, 2)
        XCTAssertEqual(r.cache?.hitRatePct, 6.7)
        XCTAssertEqual(r.uptimeS, 670911)
    }

    func testNetwork() throws {
        let json = #"{"inboundBps":160,"outboundBps":66,"interfaceCount":2,"totalRxBytes":2496281670,"totalTxBytes":1633727005,"history":[{"inboundBps":7077,"outboundBps":8661,"ts":1797649261291}]}"#
        let r = try JSONCoding.decoder.decode(NetworkReply.self, from: Data(json.utf8))
        XCTAssertEqual(r.history?.count, 1)
    }

    func testLimitsAndStatus() throws {
        let l = #"{"limits":[{"kind":"database","id":1,"name":"db","nodeId":null,"port":1101,"extraPorts":[],"cpu":0,"memoryMb":0,"diskMb":0,"backups":0}],"enforcement":{"method":"cgroups","reason":"","works":true},"isolation":{"active":true,"reason":"","requested":true}}"#
        XCTAssertEqual(try JSONCoding.decoder.decode(LimitsReply.self, from: Data(l.utf8)).limits.first?.name, "db")
        let w = #"{"active":true,"installed":true,"running":true,"version":"v2.11.9 h1:abc"}"#
        XCTAssertEqual(try JSONCoding.decoder.decode(WebServerStatus.self, from: Data(w.utf8)).running, true)
        let u = #"{"error":null,"finished_at":null,"logs":[],"progress":0,"started_at":null,"status":"idle","step":"Ready"}"#
        XCTAssertEqual(try JSONCoding.decoder.decode(UpdateStatusReply.self, from: Data(u.utf8)).status, "idle")
        let e = #"{"events":[],"latestId":0}"#
        XCTAssertTrue(try JSONCoding.decoder.decode(LimitEventsReply.self, from: Data(e.utf8)).events.isEmpty)
    }

    func testRateFormat() {
        XCTAssertEqual(formatRate(160).unit, "B/s")
        XCTAssertEqual(formatRate(2_500_000).unit, "MB/s")
    }
}

final class UsageDecodingTests: XCTestCase {
    func testUsage() throws {
        let json = #"{"projectId":1,"projectKind":"website","status":"running","running":true,"port":3000,"cpu":{"percent":0.4,"hostCores":2,"activePids":3},"ram":{"bytes":115650000,"formatted":"110.4 MB","hostTotalBytes":1,"hostTotalFormatted":"12 GB","percentOfHost":0.9},"disk":{"bytes":2,"formatted":"193.5 MB","vpsTotalBytes":3,"vpsFreeBytes":4,"vpsFreeFormatted":"1 GB","percentOfVps":0.1},"network":{"inboundBps":160,"outboundBps":66,"totalRxBytes":1,"totalTxBytes":2,"interfaceCount":1,"history":[{"inboundBps":1,"outboundBps":2,"ts":3}]}}"#
        let u = try JSONCoding.decoder.decode(UsageReply.self, from: Data(json.utf8))
        XCTAssertEqual(u.ram.formatted, "110.4 MB")
        XCTAssertEqual(u.network.history?.count, 1)
    }
}

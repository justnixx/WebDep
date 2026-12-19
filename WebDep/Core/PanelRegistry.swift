import Foundation

/// One panel this phone is signed in to.
struct PanelProfile: Codable, Identifiable, Equatable {
    let id: String
    var name: String
    var url: String
    /// An SF Symbol from `PanelRegistry.icons`, so panels are easy to tell apart.
    var icon: String
    /// When the panel was last opened, shown in the switcher.
    var lastOpened: Date?

    var host: String { URL(string: url)?.host ?? url }

    init(id: String, name: String, url: String, icon: String = PanelRegistry.icons[0], lastOpened: Date? = nil) {
        self.id = id; self.name = name; self.url = url; self.icon = icon; self.lastOpened = lastOpened
    }

    // Panels saved before icons existed still load.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        url = try c.decode(String.self, forKey: .url)
        icon = try c.decodeIfPresent(String.self, forKey: .icon) ?? PanelRegistry.icons[0]
        lastOpened = try c.decodeIfPresent(Date.self, forKey: .lastOpened)
    }
}

/// The list of panels and which one is active. Plain data with no storage of its own, so the
/// rules (same address means same panel, what becomes active after a removal) are easy to test.
struct PanelRegistry: Codable, Equatable {
    var panels: [PanelProfile] = []
    var activeID: String?

    var active: PanelProfile? { panels.first { $0.id == activeID } }

    /// Icons handed out in turn to new panels.
    static let icons = ["server.rack", "building.2.fill", "cloud.fill", "house.fill", "briefcase.fill", "bolt.fill"]

    mutating func touch(_ id: String, at date: Date = Date()) {
        if let i = panels.firstIndex(where: { $0.id == id }) { panels[i].lastOpened = date }
    }

    mutating func setIcon(_ id: String, _ icon: String) {
        if Self.icons.contains(icon), let i = panels.firstIndex(where: { $0.id == id }) { panels[i].icon = icon }
    }

    private static func key(_ url: URL) -> String {
        url.absoluteString.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    /// Adds the panel, or finds it when this address is already known, and makes it active.
    @discardableResult
    mutating func upsert(url: URL) -> PanelProfile {
        let k = Self.key(url)
        if let existing = panels.first(where: { Self.key(URL(string: $0.url) ?? url) == k }) {
            activeID = existing.id
            return existing
        }
        let profile = PanelProfile(id: UUID().uuidString, name: Self.defaultName(for: url), url: url.absoluteString, icon: Self.icons[panels.count % Self.icons.count])
        panels.append(profile)
        activeID = profile.id
        return profile
    }

    mutating func rename(_ id: String, to name: String) {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40)
        guard !clean.isEmpty, let i = panels.firstIndex(where: { $0.id == id }) else { return }
        panels[i].name = String(clean)
    }

    /// Removes a panel. If it was the active one, the first remaining panel becomes active.
    @discardableResult
    mutating func remove(_ id: String) -> PanelProfile? {
        guard let i = panels.firstIndex(where: { $0.id == id }) else { return nil }
        let gone = panels.remove(at: i)
        if activeID == id { activeID = panels.first?.id }
        return gone
    }

    static func defaultName(for url: URL) -> String {
        let host = url.host ?? url.absoluteString
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}

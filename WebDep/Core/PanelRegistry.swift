import Foundation

/// One panel this phone is signed in to.
struct PanelProfile: Codable, Identifiable, Equatable {
    let id: String
    var name: String
    var url: String

    var host: String { URL(string: url)?.host ?? url }
}

/// The list of panels and which one is active. Plain data with no storage of its own, so the
/// rules (same address means same panel, what becomes active after a removal) are easy to test.
struct PanelRegistry: Codable, Equatable {
    var panels: [PanelProfile] = []
    var activeID: String?

    var active: PanelProfile? { panels.first { $0.id == activeID } }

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
        let profile = PanelProfile(id: UUID().uuidString, name: Self.defaultName(for: url), url: url.absoluteString)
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

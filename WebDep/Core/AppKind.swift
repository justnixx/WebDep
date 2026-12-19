import SwiftUI

/// The four kinds of thing the panel runs.
enum Kind: String, CaseIterable, Hashable, Identifiable {
    case website, service, game, database

    var id: String { rawValue }

    init(project: Project) {
        let type = project.projectType ?? ""
        if project.projectKind == "service" && (type == "game" || type.hasPrefix("game:")) {
            self = .game
        } else if project.projectKind == "service" {
            self = .service
        } else {
            self = .website
        }
    }

    var title: String {
        switch self {
        case .website: "Websites"
        case .service: "Services"
        case .game: "Games"
        case .database: "Databases"
        }
    }

    var singular: String {
        switch self {
        case .website: "Website"
        case .service: "Service"
        case .game: "Game server"
        case .database: "Database"
        }
    }

    var icon: String {
        switch self {
        case .website: "globe"
        case .service: "server.rack"
        case .game: "gamecontroller.fill"
        case .database: "cylinder.split.1x2.fill"
        }
    }
}

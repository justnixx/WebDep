import UIKit

/// Small physical confirmations. iOS skips them when the user has turned haptics off.
@MainActor
enum Haptics {
    /// An action went through.
    static func success() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    /// Something failed or was refused.
    static func failure() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
    /// A choice that deserves a second look, such as a confirmation.
    static func warning() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    /// Moving between items, such as switching panel.
    static func selection() { UISelectionFeedbackGenerator().selectionChanged() }
    /// A soft tap for a button press.
    static func tap() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
}

import SwiftUI

/// Design tokens. Views never use raw sizes or colours: they read from here, so a restyle
/// is a change in this folder and nowhere else.
enum Spacing {
    static let xxs: CGFloat = 2
    static let xs: CGFloat = 4
    static let s: CGFloat = 8
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    /// Buttons and dialog buttons.
    static let control: CGFloat = 16
    /// Banners.
    static let banner: CGFloat = 18
    static let xl: CGFloat = 24
    static let xxl: CGFloat = 32
}

enum Radius {
    static let s: CGFloat = 9
    static let m: CGFloat = 12
    static let l: CGFloat = 16
    /// Tiles and fields.
    static let xl: CGFloat = 22
    /// Buttons, including the ones in dialogs.
    static let control: CGFloat = 16
    /// Banners.
    static let banner: CGFloat = 18
}

/// Role-named colours. They mirror the website palette; semantic system colours do the rest
/// so Dark Mode and Increased Contrast keep working.
enum Brand {
    static let blue = Color(red: 0.231, green: 0.510, blue: 0.965)   // #3b82f6
    static let cyan = Color(red: 0.220, green: 0.741, blue: 0.973)   // #38bdf8
    static let navy = Color(red: 0.059, green: 0.090, blue: 0.165)   // #0f172a
    static let gradient = LinearGradient(colors: [blue, cyan], startPoint: .topLeading, endPoint: .bottomTrailing)
}

extension Color {
    static let surfaceScreen = Color(.systemGroupedBackground)
    static let surfaceCard = Color(.secondarySystemGroupedBackground)
    static let actionPrimary = Brand.blue
    static let statusSuccess = Color.green
    static let statusWarning = Color.orange
    static let statusDanger = Color.red
    static let statusIdle = Color.gray
}

/// One text style is font + weight + design. Call sites pick a style, never a size.
struct AppTextStyle: Sendable {
    var font: Font
    var monospacedDigits = false

    static let display = AppTextStyle(font: .largeTitle.bold())
    static let title = AppTextStyle(font: .title3.bold())
    static let headline = AppTextStyle(font: .headline)
    static let body = AppTextStyle(font: .body)
    static let bodyMedium = AppTextStyle(font: .body.weight(.medium))
    static let bodyStrong = AppTextStyle(font: .body.weight(.semibold))
    static let subhead = AppTextStyle(font: .subheadline)
    static let subheadMedium = AppTextStyle(font: .subheadline.weight(.medium))
    static let subheadStrong = AppTextStyle(font: .subheadline.weight(.semibold))
    static let subheadNumeric = AppTextStyle(font: .subheadline, monospacedDigits: true)
    static let footnote = AppTextStyle(font: .footnote)
    static let footnoteStrong = AppTextStyle(font: .footnote.bold())
    static let caption = AppTextStyle(font: .caption)
    static let micro = AppTextStyle(font: .caption2)
    static let microNumeric = AppTextStyle(font: .caption2, monospacedDigits: true)
    static let badge = AppTextStyle(font: .caption2.weight(.semibold))
    static let mono = AppTextStyle(font: .system(.body, design: .monospaced))
    static let monoStrong = AppTextStyle(font: .system(.subheadline, design: .monospaced).weight(.semibold))
    static let monoFootnote = AppTextStyle(font: .system(.footnote, design: .monospaced))
    static let monoSmall = AppTextStyle(font: .system(.caption, design: .monospaced))
}

extension View {
    @ViewBuilder
    func appText(_ style: AppTextStyle) -> some View {
        if style.monospacedDigits {
            font(style.font).monospacedDigit()
        } else {
            font(style.font)
        }
    }
}

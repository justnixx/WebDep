import SwiftUI

/// A switch in a tile, with a line saying what it does.
struct ToggleRow: View {
    let title: LocalizedStringKey
    var subtitle: LocalizedStringKey?
    @Binding var isOn: Bool

    var body: some View {
        BentoTile {
            Toggle(isOn: $isOn) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(title).appText(.bodyMedium)
                    if let subtitle { Text(subtitle).appText(.caption).foregroundStyle(.secondary) }
                }
            }
            .tint(Brand.blue)
        }
    }
}

/// Pick one of a few fixed choices from a menu.
struct OptionRow<Value: Hashable>: View {
    let title: LocalizedStringKey
    var subtitle: LocalizedStringKey?
    let options: [(label: String, value: Value)]
    @Binding var selection: Value

    var body: some View {
        BentoTile {
            HStack {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(title).appText(.bodyMedium)
                    if let subtitle { Text(subtitle).appText(.caption).foregroundStyle(.secondary) }
                }
                Spacer(minLength: Spacing.s)
                Picker(title, selection: $selection) {
                    ForEach(options.indices, id: \.self) { Text(options[$0].label).tag(options[$0].value) }
                }
                .labelsHidden()
                .tint(Brand.blue)
            }
        }
    }
}

/// A whole number you step up and down.
struct StepperRow: View {
    let title: LocalizedStringKey
    var subtitle: LocalizedStringKey?
    @Binding var value: Int
    let range: ClosedRange<Int>
    var step = 1
    var format: (Int) -> String = { String($0) }

    var body: some View {
        BentoTile {
            Stepper(value: $value, in: range, step: step) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(title).appText(.bodyMedium)
                    Text(format(value)).appText(.subheadNumeric).foregroundStyle(Brand.blue)
                    if let subtitle { Text(subtitle).appText(.caption).foregroundStyle(.secondary) }
                }
            }
        }
    }
}

/// A resource limit: off means no limit, on shows a stepper. The stored value is text, 0 for none.
struct LimitRow: View {
    let title: LocalizedStringKey
    @Binding var value: String
    let unit: String
    let step: Int
    let initial: Int
    var maximum = 1_000_000

    private var number: Int { Int(value) ?? 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            Toggle(isOn: Binding(get: { number > 0 }, set: { value = String($0 ? initial : 0) })) {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(title).appText(.subheadMedium)
                    Text(number > 0 ? "\(number)\(unit)" : "No limit").appText(.caption).foregroundStyle(.secondary)
                }
            }
            .tint(Brand.blue)
            if number > 0 {
                Stepper("Amount", value: Binding(get: { number }, set: { value = String($0) }), in: step...maximum, step: step)
                    .labelsHidden()
                    .accessibilityLabel(title)
            }
        }
    }
}

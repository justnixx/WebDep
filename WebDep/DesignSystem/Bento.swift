import Charts
import SwiftUI

/// A rounded tile. Tiles are the building block of the Home and detail screens.
struct BentoTile<Content: View>: View {
    var title: LocalizedStringKey?
    var icon: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.s) {
            if title != nil || icon != nil {
                HStack(spacing: Spacing.xs + 2) {
                    if let icon { Image(systemName: icon).appText(.footnoteStrong).foregroundStyle(.secondary).accessibilityHidden(true) }
                    if let title { Text(title).appText(.footnote).foregroundStyle(.secondary) }
                }
            }
            content
        }
        .padding(Spacing.m + Spacing.xxs)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }
}

/// A big number with an optional unit.
struct BigNumber: View {
    let value: String
    var unit: String?
    var tint: Color = .primary
    var size: CGFloat = 30

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Spacing.xs) {
            Text(value).font(.system(size: size, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(tint)
            if let unit { Text(unit).appText(.footnote).foregroundStyle(.secondary) }
        }
        .lineLimit(1).minimumScaleFactor(0.6)
    }
}

/// A line graph with a soft fill and a dot on the latest value. Axes are hidden on purpose.
/// Long or spiky series are averaged into a few points and smoothed, and the vertical scale
/// only moves when the data really leaves it, so the line glides instead of jumping.
struct LineSpark: View {
    let values: [Double]
    var tint: Color = Brand.blue
    var ceiling: Double?
    var height: CGFloat = 46
    /// More points than this are averaged together before drawing.
    var maxPoints = 90
    /// 1 follows every sample, lower is smoother.
    var smoothing = 0.4
    var format: (Double) -> String = { $0 < 10 ? String(format: "%.1f%%", $0) : String(format: "%.0f%%", $0) }
    @State private var window: ClosedRange<Double>?

    private var smooth: [Double] {
        var data = values
        if data.count > maxPoints {
            let size = Double(data.count) / Double(maxPoints)
            data = (0..<maxPoints).map { i in
                let lo = Int(Double(i) * size), hi = max(lo + 1, Int(Double(i + 1) * size))
                let chunk = data[lo..<min(hi, data.count)]
                return chunk.reduce(0, +) / Double(chunk.count)
            }
        }
        var out: [Double] = []
        for v in data { out.append(out.last.map { $0 + (v - $0) * smoothing } ?? v) }
        return out
    }

    private func target(_ data: [Double]) -> ClosedRange<Double> {
        let hi = data.max() ?? 1, lo = data.min() ?? 0
        let pad = max((hi - lo) * 0.25, max(hi * 0.08, 0.4))
        let top = min(ceiling ?? .infinity, hi + pad)
        let lower = max(0, lo - pad)
        return lower...max(top, lower + 1)
    }

    /// Grow at once when data leaves the window; shrink only when it is clearly too loose.
    private func nextWindow(_ data: [Double], from current: ClosedRange<Double>) -> ClosedRange<Double> {
        let t = target(data)
        let outside = (data.max() ?? 0) > current.upperBound * 0.95 || (data.min() ?? 0) < current.lowerBound
        let tooLoose = (t.upperBound - t.lowerBound) < (current.upperBound - current.lowerBound) * 0.6
        return (outside || tooLoose) ? t : current
    }

    var body: some View {
        if values.count < 3 {
            Text("Collecting data…").appText(.micro).foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, minHeight: height, alignment: .bottomLeading)
        } else {
            let data = smooth
            let shown = window ?? target(data)
            Chart {
                ForEach(Array(data.enumerated()), id: \.offset) { i, v in
                    AreaMark(x: .value("Time", i), yStart: .value("Base", shown.lowerBound), yEnd: .value("Value", v)).foregroundStyle(tint.opacity(0.14)).interpolationMethod(.monotone)
                    LineMark(x: .value("Time", i), y: .value("Value", v)).foregroundStyle(tint).lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round)).interpolationMethod(.monotone)
                }
                if let last = data.last {
                    PointMark(x: .value("Time", data.count - 1), y: .value("Value", last)).foregroundStyle(tint).symbolSize(40)
                }
            }
            .chartXAxis(.hidden).chartYAxis(.hidden)
            .chartXScale(domain: 0...max(data.count - 1, 1))
            .chartYScale(domain: shown)
            .chartPlotStyle { $0.clipped() }
            .frame(height: height)
            .clipped()
            .animation(.easeInOut(duration: 0.8), value: window)
            .onAppear { window = target(smooth) }
            .onChange(of: values) { _, _ in window = nextWindow(smooth, from: window ?? target(smooth)) }
            .accessibilityLabel("Graph, latest value \(format(values.last ?? 0)), range \(format(values.min() ?? 0)) to \(format(values.max() ?? 0))")
            Text("Range \(format(values.min() ?? 0)) to \(format(values.max() ?? 0))").appText(.micro).foregroundStyle(.tertiary)
        }
    }
}

/// A thin level bar: how full something is.
struct LevelBar: View {
    let fraction: Double
    var tint: Color = Brand.blue

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.primary.opacity(0.08))
                Capsule().fill(tint).frame(width: max(6, geo.size.width * min(max(fraction, 0), 1)))
            }
        }
        .frame(height: 6)
        .accessibilityElement()
        .accessibilityValue("\(Int(min(max(fraction, 0), 1) * 100)) percent")
    }
}

/// A ring showing a share, with text in the middle.
struct RingGauge: View {
    let fraction: Double
    var tint: Color = .statusSuccess
    var label: String

    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.08), lineWidth: 8)
            Circle().trim(from: 0, to: min(max(fraction, 0), 1))
                .stroke(tint, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text(label).appText(.footnoteStrong).monospacedDigit()
        }
        .frame(width: 64, height: 64)
        .accessibilityElement()
        .accessibilityLabel(label)
    }
}

/// Status as an icon and a word, never colour alone.
struct StatusPill: View {
    enum State { case good, warn, bad, idle }
    let text: String
    var state: State = .good

    private var tint: Color {
        switch state {
        case .good: .statusSuccess
        case .warn: .statusWarning
        case .bad: .statusDanger
        case .idle: .secondary
        }
    }

    private var icon: String {
        switch state {
        case .good: "checkmark.circle.fill"
        case .warn: "exclamationmark.triangle.fill"
        case .bad: "xmark.octagon.fill"
        case .idle: "pause.circle.fill"
        }
    }

    var body: some View {
        Label(text, systemImage: icon)
            .labelStyle(.titleAndIcon)
            .appText(.badge)
            .foregroundStyle(tint)
            .padding(.horizontal, Spacing.s).padding(.vertical, Spacing.xs)
            .background(tint.opacity(0.12), in: Capsule())
    }
}

extension Radius {
    static let xl: CGFloat = 22
}

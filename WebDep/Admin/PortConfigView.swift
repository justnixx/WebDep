import SwiftUI

/// "Port Config" on the website: each node's ports as a map. Open or close them, set the range,
/// and manage the apps using them.
struct PortConfigView: View {
    @Environment(AppModel.self) private var model
    @State private var nodes: [ClusterNodeInfo]?
    @State private var nodeID = 0
    @State private var error: String?

    var body: some View {
        Screen {
            AsyncContent(value: nodes, error: error, isEmpty: { $0.isEmpty }, emptyTitle: "No nodes", emptyIcon: "server.rack", retry: { await load() }) { list in
                if list.count > 1 { ChipBar(options: list.map { ($0.title, $0.id) }, selection: $nodeID) }
                if let node = list.first(where: { $0.id == nodeID }) ?? list.first {
                    PortManager(node: node, others: list.filter { $0.id != node.id && $0.status == "online" }).id(node.id)
                }
            }
        }
        .navigationTitle("Port Config")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let list = try await model.call { try await $0.get([ClusterNodeInfo].self, "/api/cluster/nodes") }
            nodes = list
            if !list.contains(where: { $0.id == nodeID }) { nodeID = (list.first(where: \.isLocal) ?? list.first)?.id ?? 0 }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }
}

/// The same manager on its own screen, from a node's page.
struct PortManagerScreen: View {
    let node: ClusterNodeInfo

    var body: some View {
        Screen { PortManager(node: node, others: []) }
            .navigationTitle("Ports")
            .navigationBarTitleDisplayMode(.inline)
    }
}

enum PortFilter: String, CaseIterable { case all, used, free, closed }

struct PortManager: View {
    @Environment(AppModel.self) private var model
    let node: ClusterNodeInfo
    let others: [ClusterNodeInfo]

    @State private var reply: NodePortsReply?
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false
    @State private var filter = PortFilter.all
    @State private var search = ""
    @State private var selectMode = false
    @State private var selected: Set<Int> = []
    @State private var detail: Int?
    @State private var minText = ""
    @State private var maxText = ""
    @State private var addText = ""
    @State private var confirmRemove = false

    private var ports: [NodePortsReply.PoolPort] { reply?.pool.ports ?? [] }
    private func count(_ s: NodePortsReply.PoolPort.State) -> Int { ports.filter { $0.state == s }.count }

    private var shown: [NodePortsReply.PoolPort] {
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        return ports.filter { p in
            let byState: Bool
            switch filter {
            case .all: byState = true
            case .used: byState = p.state == .used || p.state == .extra
            case .free: byState = p.state == .free
            case .closed: byState = p.state == .closed
            }
            return byState && (q.isEmpty || String(p.port).contains(q) || (p.usedBy?.name.lowercased().contains(q) ?? false))
        }
    }

    var body: some View {
        VStack(spacing: Spacing.s + 2) {
            if let error { ErrorBanner(text: error) }
            if let notice { NoticeBanner(text: notice) }
            if let reply {
                header(reply)
                firewall(reply)
                settings(reply)
                FieldBox(icon: "magnifyingglass") { TextField("Search a port or app", text: $search).textInputAutocapitalization(.never).autocorrectionDisabled() }
                filters
                map
                if selectMode && !selected.isEmpty { bulkBar }
                apps
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .task { await load() }
        .sheet(item: Binding(get: { detail.map { PortID(port: $0) } }, set: { detail = $0?.port })) { item in
            if let p = ports.first(where: { $0.port == item.port }) {
                PortDetailSheet(node: node, port: p) { result in apply(result) }
                    .presentationDetents([.medium, .large])
            }
        }
        .confirmAlert("Remove \(selected.count) ports?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) { bulk(path: "/ports/remove", method: "POST", body: ["ports": removable.map(String.init).joined(separator: ",")], done: "Ports removed.") }
        } message: {
            Text("They leave this node's list and are closed in the firewall.")
        }
    }

    private struct PortID: Identifiable { let port: Int; var id: Int { port } }

    // MARK: Pieces

    private func header(_ r: NodePortsReply) -> some View {
        BentoTile {
            HStack {
                VStack(alignment: .leading, spacing: Spacing.xxs) {
                    Text(node.title).appText(.title)
                    Text([node.publicIp.map { "IP \($0)" }, r.pool.portMin.map { "Range \($0)–\(r.pool.portMax ?? $0)" } ?? "No port range"].compactMap { $0 }.joined(separator: " · "))
                        .appText(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                StatusPill(text: node.status == "online" ? "Online" : node.status.capitalized, state: node.status == "online" ? .good : .idle)
            }
            HStack {
                stat("In use", count(.used), Brand.blue)
                stat("Extra", count(.extra), .indigo)
                stat("Free", count(.free), .statusSuccess)
                stat("Closed", count(.closed), .secondary)
            }
            if !ports.isEmpty { usageBar }
        }
    }

    private func stat(_ title: String, _ n: Int, _ tint: Color) -> some View {
        VStack(spacing: Spacing.xxs) {
            Text(String(n)).appText(.title).foregroundStyle(tint).monospacedDigit()
            Text(title).appText(.micro).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private var usageBar: some View {
        GeometryReader { geo in
            HStack(spacing: 2) {
                seg(count(.used), Brand.blue, geo.size.width)
                seg(count(.extra), .indigo, geo.size.width)
                seg(count(.free), .statusSuccess, geo.size.width)
                seg(count(.closed), Color.secondary.opacity(0.5), geo.size.width)
            }
        }
        .frame(height: 8).clipShape(Capsule()).accessibilityHidden(true)
    }

    @ViewBuilder private func seg(_ n: Int, _ tint: Color, _ width: CGFloat) -> some View {
        if n > 0 { Rectangle().fill(tint).frame(width: max(4, width * CGFloat(n) / CGFloat(max(ports.count, 1)))) }
    }

    @ViewBuilder private func firewall(_ r: NodePortsReply) -> some View {
        if r.firewallManaged == true, ports.contains(where: \.inPool), let fw = r.pool.firewall {
            BentoTile {
                HStack {
                    if fw.state == "ok" {
                        StatusPill(text: "Firewall in sync", state: .good)
                        if let t = fw.syncedAt { Text(Date(timeIntervalSince1970: t), style: .relative).appText(.caption).foregroundStyle(.secondary) }
                    } else {
                        StatusPill(text: fw.state == "failed" ? "Firewall failed" : "Firewall waiting", state: fw.state == "failed" ? .bad : .warn)
                    }
                    Spacer()
                    Button("Sync now") { run("POST", "/api/cluster/nodes/\(node.id)/firewall-sync", nil, "Firewall updated.") }.appText(.subheadStrong)
                }
                if let e = fw.error, !e.isEmpty { Text(e).appText(.caption).foregroundStyle(Color.statusDanger) }
            }
        }
    }

    private func settings(_ r: NodePortsReply) -> some View {
        DisclosureGroup("Port settings") {
            VStack(alignment: .leading, spacing: Spacing.s + 2) {
                Text("Port range").appText(.caption).foregroundStyle(.secondary)
                HStack(spacing: Spacing.s) {
                    FieldBox(icon: "arrow.down.to.line") { TextField("Lowest", text: $minText).keyboardType(.numberPad) }
                    FieldBox(icon: "arrow.up.to.line") { TextField("Highest", text: $maxText).keyboardType(.numberPad) }
                }
                Button { if let lo = Int(minText), let hi = Int(maxText) { run("PUT", "/api/cluster/nodes/\(node.id)/port-range", ["min": lo, "max": hi], "Port range saved.") } } label: { Text("Save range") }
                    .buttonStyle(ActionButtonStyle()).disabled(busy || Int(minText) == nil || Int(maxText) == nil)
                Text("New ports go to apps lowest first and stay private until you make them public. Ports dropped from the range are removed unless an app uses them.").appText(.caption).foregroundStyle(.secondary)
                Text("Add ports outside the range").appText(.caption).foregroundStyle(.secondary).padding(.top, Spacing.xs)
                FieldBox(icon: "plus.circle") { TextField("Ports or ranges, like 8000-8010, 9090", text: $addText).keyboardType(.numbersAndPunctuation).autocorrectionDisabled() }
                Button { let t = addText; addText = ""; run("POST", "/api/cluster/nodes/\(node.id)/ports", ["ports": t], "Ports added and opened.") } label: { Text("Add ports") }
                    .buttonStyle(ActionButtonStyle()).disabled(busy || addText.trimmingCharacters(in: .whitespaces).isEmpty)
            }
            .padding(.top, Spacing.s)
        }
        .appText(.subheadStrong)
        .padding(Spacing.m + Spacing.xxs)
        .background(Color.surfaceCard, in: RoundedRectangle(cornerRadius: Radius.xl, style: .continuous))
    }

    private var filters: some View {
        HStack {
            ChipBar(options: PortFilter.allCases.map { f in
                let n: Int
                switch f {
                case .all: n = ports.count
                case .used: n = count(.used) + count(.extra)
                case .free: n = count(.free)
                case .closed: n = count(.closed)
                }
                return ("\(f.rawValue.capitalized) \(n)", f)
            }, selection: $filter)
            Button { selectMode.toggle(); if !selectMode { selected = [] } } label: {
                Text(selectMode ? "Done" : "Select").appText(.subheadStrong).padding(.horizontal, Spacing.m).frame(minHeight: 36)
                    .background(selectMode ? Brand.blue.opacity(0.18) : Color.surfaceCard, in: Capsule())
            }
            .buttonStyle(.plain).accessibilityAddTraits(selectMode ? .isSelected : [])
        }
    }

    @ViewBuilder private var map: some View {
        if ports.isEmpty {
            BentoTile { Text("No ports yet. Open Port settings to set a range for this node.").appText(.footnote).foregroundStyle(.secondary) }
        } else if shown.isEmpty {
            BentoTile { Text("No port matches.").appText(.footnote).foregroundStyle(.secondary) }
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 78), spacing: Spacing.s)], spacing: Spacing.s) {
                ForEach(shown) { p in tile(p) }
            }
        }
    }

    private func tint(_ s: NodePortsReply.PoolPort.State) -> Color {
        switch s {
        case .used: Brand.blue
        case .extra: .indigo
        case .free: .statusSuccess
        case .closed: .secondary
        }
    }

    private func tile(_ p: NodePortsReply.PoolPort) -> some View {
        let on = selected.contains(p.port)
        return Button {
            if selectMode { if on { selected.remove(p.port) } else { selected.insert(p.port) } } else { detail = p.port }
        } label: {
            VStack(spacing: Spacing.xxs) {
                HStack(spacing: 3) {
                    Text(verbatim: String(p.port)).appText(.subheadStrong).monospacedDigit()
                    if p.isPublic { Image(systemName: "globe").font(.system(size: 9)).accessibilityLabel("Public") }
                }
                Text(p.usedBy?.name ?? (p.state == .closed ? "Closed" : "Free")).appText(.micro).lineLimit(1).opacity(0.8)
            }
            .foregroundStyle(tint(p.state))
            .frame(maxWidth: .infinity, minHeight: 54)
            .padding(.horizontal, Spacing.xs)
            .background(tint(p.state).opacity(0.13), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(on ? Brand.blue : (p.inPool ? .clear : tint(p.state).opacity(0.5)), lineWidth: on ? 2.5 : 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Port \(p.port), \(p.usedBy?.name ?? (p.state == .closed ? "closed" : "free"))\(p.isPublic ? ", public" : "")")
    }

    private var picked: [NodePortsReply.PoolPort] { ports.filter { selected.contains($0.port) } }
    private var removable: [Int] { picked.filter { $0.usedBy == nil }.map(\.port) }

    private var bulkBar: some View {
        BentoTile {
            Text("\(selected.count) selected").appText(.bodyMedium)
            let free = picked.filter { $0.usedBy == nil }
            HStack(spacing: Spacing.s) {
                bulkButton("Open", "lock.open") { bulk(path: "/ports", method: "PATCH", body: ["ports": picked.filter { !$0.open }.map { String($0.port) }.joined(separator: ","), "open": true], done: "Ports opened.") }
                bulkButton("Close", "lock") { bulk(path: "/ports", method: "PATCH", body: ["ports": free.filter(\.open).map { String($0.port) }.joined(separator: ","), "open": false], done: "Ports closed.") }
            }
            HStack(spacing: Spacing.s) {
                bulkButton("Public", "globe") { bulk(path: "/ports", method: "PATCH", body: ["ports": free.filter { !$0.public }.map { String($0.port) }.joined(separator: ","), "public": true], done: "Ports made public.") }
                bulkButton("Private", "eye.slash") { bulk(path: "/ports", method: "PATCH", body: ["ports": free.filter(\.public).map { String($0.port) }.joined(separator: ","), "public": false], done: "Ports made private.") }
            }
            Button(role: .destructive) { confirmRemove = true } label: { Label("Remove \(removable.count)", systemImage: "trash").frame(maxWidth: .infinity, minHeight: 44) }
                .buttonStyle(ActionButtonStyle(tint: .red)).disabled(removable.isEmpty || busy)
            Text("Ports in use by an app are left unchanged.").appText(.caption).foregroundStyle(.secondary)
        }
    }

    private func bulkButton(_ title: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Label(title, systemImage: icon).frame(maxWidth: .infinity, minHeight: 44) }.buttonStyle(ActionButtonStyle()).disabled(busy)
    }

    @ViewBuilder private var apps: some View {
        let list = appRows
        if !list.isEmpty {
            Text("Apps on this node").appText(.subheadStrong).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.top, Spacing.s)
            ForEach(list, id: \.key) { a in
                BentoTile {
                    HStack {
                        VStack(alignment: .leading, spacing: Spacing.xxs) {
                            Text(a.name).appText(.bodyMedium)
                            Text(([a.main.map { "Port \($0)" }].compactMap { $0 } + (a.extra.isEmpty ? [] : ["extra " + a.extra.map(String.init).joined(separator: ", ")])).joined(separator: " · "))
                                .appText(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        StatusPill(text: a.running ? "Running" : "Stopped", state: a.running ? .good : .idle)
                    }
                    if a.kind != "database" {
                        HStack(spacing: Spacing.s) {
                            Button { run("POST", "/api/projects/\(a.id)/\(a.running ? "stop" : "start")", nil, a.running ? "App stopped." : "App started.") } label: {
                                Label(a.running ? "Stop" : "Start", systemImage: a.running ? "stop.fill" : "play.fill").frame(maxWidth: .infinity, minHeight: 40)
                            }
                            .buttonStyle(ActionButtonStyle(tint: a.running ? .red : Brand.blue))
                            if !others.isEmpty {
                                NavigationLink { AppMoveView(projectID: a.id, name: a.name) } label: { Label("Move", systemImage: "arrow.left.arrow.right").frame(maxWidth: .infinity, minHeight: 40) }
                                    .buttonStyle(ActionButtonStyle())
                            }
                        }
                    }
                }
            }
        }
    }

    private struct AppRow { let key: String; let kind: String; let id: Int; let name: String; var main: Int?; var extra: [Int]; var running: Bool }

    private var appRows: [AppRow] {
        var map: [String: AppRow] = [:]
        for p in ports {
            guard let u = p.usedBy else { continue }
            let key = "\(u.kind)-\(u.id)"
            var row = map[key] ?? AppRow(key: key, kind: u.kind, id: u.id, name: u.name, main: nil, extra: [], running: u.running)
            if u.role == "extra" { row.extra.append(p.port) } else { row.main = p.port }
            map[key] = row
        }
        return map.values.sorted { ($0.main ?? 0) < ($1.main ?? 0) }
    }

    // MARK: Requests

    private func load() async {
        do {
            let id = node.id
            let r = try await model.call { try await $0.get(NodePortsReply.self, "/api/cluster/nodes/\(id)/ports") }
            reply = r
            minText = r.pool.portMin.map(String.init) ?? minText
            maxText = r.pool.portMax.map(String.init) ?? maxText
            selected = selected.filter { s in r.pool.ports.contains { $0.port == s } }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func bulk(path: String, method: String, body: [String: Any], done: String) {
        guard let list = body["ports"] as? String, !list.isEmpty else { return }
        run(method, "/api/cluster/nodes/\(node.id)\(path)", body, done) { selected = [] }
    }

    private func apply(_ r: NodePortsReply?) { if let r { reply = r } else { Task { await load() } } }

    private func run(_ method: String, _ path: String, _ body: [String: Any]?, _ done: String, after: (() -> Void)? = nil) {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Change ports on \(node.title)") else { return }
            do {
                let data = try await model.call { try await $0.send(method, path, body: body) }
                if let r = try? JSONCoding.decoder.decode(NodePortsReply.self, from: data) {
                    reply = r
                    notice = r.firewallNote.map { "\(done) \($0)" } ?? done
                } else {
                    notice = done
                    await load()
                }
                after?()
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

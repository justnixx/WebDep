import SwiftUI

/// Browse an app's files, read and edit text files, create folders and delete.
struct FilesView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let title: String
    var path = ""

    @State private var list: FileList?
    @State private var error: String?
    @State private var newFolder = false
    @State private var folderName = ""
    @State private var pendingDelete: FileEntry?

    var body: some View {
        Screen {
            AsyncContent(value: list, error: error, isEmpty: { $0.entries.isEmpty }, emptyTitle: "This folder is empty", emptyIcon: "folder", retry: { await load() }) { list in
                VStack(spacing: Spacing.s + 2) {
                    ForEach(list.entries) { entry in
                        row(entry)
                    }
                }
            }
        }
        .navigationTitle(path.isEmpty ? "Files" : (path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { newFolder = true } label: { Image(systemName: "folder.badge.plus") }
                    .accessibilityLabel("New folder")
                    .accessibilityIdentifier("files.newFolder")
            }
        }
        .alert("New folder", isPresented: $newFolder) {
            TextField("Name", text: $folderName).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("Create") { createFolder() }
            Button("Cancel", role: .cancel) { folderName = "" }
        }
        .confirmationDialog("Delete \(pendingDelete?.name ?? "")?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            if let entry = pendingDelete { Button("Delete", role: .destructive) { delete(entry) } }
        } message: {
            Text("This cannot be undone.")
        }
        .refreshable { await load() }
        .task { await load() }
    }

    @ViewBuilder private func row(_ entry: FileEntry) -> some View {
        let full = path.isEmpty ? entry.name : "\(path)/\(entry.name)"
        NavigationLink {
            if entry.isDir {
                FilesView(projectID: projectID, title: title, path: full)
            } else {
                FileEditorView(projectID: projectID, path: full)
            }
        } label: {
            Card {
                HStack(spacing: Spacing.m) {
                    IconTile(systemName: entry.isDir ? "folder.fill" : icon(for: entry.name), tint: entry.isDir ? Brand.blue : .indigo)
                    VStack(alignment: .leading, spacing: Spacing.xxs) {
                        Text(entry.name).appText(.bodyMedium).lineLimit(1)
                        if !entry.isDir {
                            Text(formatBytes(Double(entry.size))).appText(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Image(systemName: "chevron.right").appText(.footnoteStrong).foregroundStyle(.tertiary)
                        .accessibilityHidden(true)
                }
            }
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button(role: .destructive) { pendingDelete = entry } label: { Label("Delete", systemImage: "trash") }
        }
    }

    private func icon(for name: String) -> String {
        switch (name as NSString).pathExtension.lowercased() {
        case "json", "yml", "yaml", "toml", "env": "gearshape"
        case "js", "ts", "py", "rs", "swift", "go", "rb", "php", "java", "sh": "chevron.left.forwardslash.chevron.right"
        case "png", "jpg", "jpeg", "gif", "svg", "webp": "photo"
        case "md", "txt": "doc.text"
        default: "doc"
        }
    }

    private func load() async {
        do {
            let id = projectID
            let p = path
            list = try await model.call { try await $0.get(FileList.self, "/api/projects/\(id)/files", query: [URLQueryItem(name: "path", value: p)]) }
            error = nil
        } catch {
            self.error = describe(error) ?? self.error
        }
    }

    private func createFolder() {
        let name = folderName.trimmingCharacters(in: .whitespaces)
        folderName = ""
        guard !name.isEmpty else { return }
        Task {
            do {
                let id = projectID
                let full = path.isEmpty ? name : "\(path)/\(name)"
                try await model.call { try await $0.send("POST", "/api/projects/\(id)/files/mkdir", body: ["path": full]) }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }

    private func delete(_ entry: FileEntry) {
        Task {
            guard await model.authenticate(reason: "Delete \(entry.name)") else { return }
            do {
                let id = projectID
                let full = path.isEmpty ? entry.name : "\(path)/\(entry.name)"
                try await model.call { try await $0.send("DELETE", "/api/projects/\(id)/files", query: [URLQueryItem(name: "path", value: full)]) }
                await load()
            } catch {
                self.error = describe(error)
            }
        }
    }
}

struct FileEditorView: View {
    @Environment(AppModel.self) private var model
    let projectID: Int
    let path: String

    @State private var original: String?
    @State private var text = ""
    @State private var error: String?
    @State private var notice: String?
    @State private var busy = false

    var body: some View {
        VStack(spacing: 0) {
            if let error { ErrorBanner(text: error).padding(Spacing.m) }
            if let notice { NoticeBanner(text: notice).padding(.horizontal, Spacing.m) }
            if original == nil && error == nil {
                ProgressView().frame(maxHeight: .infinity)
            } else if original != nil {
                TextEditor(text: $text)
                    .appText(.monoFootnote)
                    .scrollContentBackground(.hidden)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .padding(Spacing.s)
                    .accessibilityIdentifier("files.editor")
            }
        }
        .background(Color.surfaceScreen.ignoresSafeArea())
        .navigationTitle((path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Save") { save() }
                    .disabled(busy || original == nil || text == original)
                    .accessibilityIdentifier("files.save")
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            let id = projectID
            let p = path
            let file = try await model.call { try await $0.get(FileContent.self, "/api/projects/\(id)/files/content", query: [URLQueryItem(name: "path", value: p)]) }
            original = file.content
            text = file.content
            error = nil
        } catch {
            self.error = describe(error)
        }
    }

    private func save() {
        busy = true
        notice = nil
        Task {
            defer { busy = false }
            guard await model.authenticate(reason: "Save \((path as NSString).lastPathComponent)") else { return }
            do {
                let id = projectID
                let p = path
                let t = text
                try await model.call { try await $0.send("PUT", "/api/projects/\(id)/files/content", body: ["path": p, "content": t]) }
                original = t
                notice = "Saved."
                error = nil
            } catch {
                self.error = describe(error)
            }
        }
    }
}

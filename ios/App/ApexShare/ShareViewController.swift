import UIKit
import UniformTypeIdentifiers

// "Share into Apex" (client files, 2026-12-16). The extension only copies the
// shared photo or PDF into the app group's inbox. It never signs in, uploads or
// reads anything else: the person opens Apex, answers what it is and where it
// goes, and the app uploads it with their own session.
final class ShareViewController: UIViewController {
    private static let group = "group.com.resonatebusinesssystems.apexcommandcenter"
    private static let maxBytes = 15 * 1024 * 1024
    private let label = UILabel()

    private var portuguese: Bool { (Locale.preferredLanguages.first ?? "en").hasPrefix("pt") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        label.numberOfLines = 0
        label.textAlignment = .center
        label.font = .preferredFont(forTextStyle: .headline)
        label.text = portuguese ? "Salvando…" : "Saving…"
        let done = UIButton(type: .system)
        done.setTitle(portuguese ? "Fechar" : "Done", for: .normal)
        done.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        done.addTarget(self, action: #selector(close), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [label, done])
        stack.axis = .vertical
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24)
        ])
        save()
    }

    @objc private func close() { extensionContext?.completeRequest(returningItems: nil) }

    private func inbox() -> URL? {
        guard let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.group) else { return nil }
        let dir = base.appendingPathComponent("SharedInbox", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true,
                                                 attributes: [.protectionKey: FileProtectionType.complete])
        return dir
    }

    private func save() {
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        let wanted = [UTType.pdf, UTType.jpeg, UTType.png, UTType.heic, UTType.gif, UTType.webP]
        let group = DispatchGroup()
        let lock = NSLock()
        var saved = 0
        for provider in providers {
            guard let type = wanted.first(where: { provider.hasItemConformingToTypeIdentifier($0.identifier) }),
                  let dir = inbox() else { continue }
            group.enter()
            // The file is only there during this callback, so it is copied inside it.
            provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, _ in
                defer { group.leave() }
                guard let url = url,
                      let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                      size <= Self.maxBytes else { return }
                let name = url.lastPathComponent.replacingOccurrences(of: "/", with: "_")
                let target = dir.appendingPathComponent(UUID().uuidString + "__" + name)
                if (try? FileManager.default.copyItem(at: url, to: target)) != nil {
                    lock.lock(); saved += 1; lock.unlock()
                }
            }
        }
        group.notify(queue: .main) { [weak self] in
            guard let self = self else { return }
            if saved > 0 {
                self.label.text = self.portuguese ? "Salvo. Abra o Apex para arquivar." : "Saved. Open Apex to file it."
            } else {
                self.label.text = self.portuguese ? "Não foi possível salvar. Envie um PDF ou uma foto de até 15 MB." : "Could not save it. Share a PDF or a photo up to 15 MB."
            }
        }
    }
}

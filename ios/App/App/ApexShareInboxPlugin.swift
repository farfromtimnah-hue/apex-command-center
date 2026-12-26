import Foundation
import Capacitor

// The app's side of "Share into Apex": hands the web page the files the share
// extension saved, one at a time, and removes each when it has been filed.
// Names are only ever read from the inbox folder itself.
@objc(ApexShareInboxPlugin)
public class ApexShareInboxPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ApexShareInboxPlugin"
    public let jsName = "ApexShareInbox"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise)
    ]

    private static let group = "group.com.resonatebusinesssystems.apexcommandcenter"
    private static let keepDays: TimeInterval = 7 * 24 * 3600

    private func inbox() -> URL? {
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.group)?
            .appendingPathComponent("SharedInbox", isDirectory: true)
    }

    private func names() -> [String] {
        guard let dir = inbox(), let found = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return [] }
        return found.filter { name in
            let url = dir.appendingPathComponent(name)
            // Something shared and never filed does not stay on the phone forever.
            if let made = (try? FileManager.default.attributesOfItem(atPath: url.path))?[.creationDate] as? Date,
               Date().timeIntervalSince(made) > Self.keepDays {
                try? FileManager.default.removeItem(at: url)
                return false
            }
            return true
        }.sorted()
    }

    private func file(_ call: CAPPluginCall) -> URL? {
        guard let name = call.getString("name"), names().contains(name), let dir = inbox() else { return nil }
        return dir.appendingPathComponent(name)
    }

    @objc func list(_ call: CAPPluginCall) {
        call.resolve(["files": names()])
    }

    @objc func read(_ call: CAPPluginCall) {
        guard let url = file(call), let data = try? Data(contentsOf: url) else {
            call.reject("not found")
            return
        }
        call.resolve(["data": data.base64EncodedString()])
    }

    // Sign out, or a different person signed in: nothing shared stays.
    @objc func clear(_ call: CAPPluginCall) {
        if let dir = inbox() { try? FileManager.default.removeItem(at: dir) }
        call.resolve([:])
    }

    @objc func remove(_ call: CAPPluginCall) {
        if let url = file(call) { try? FileManager.default.removeItem(at: url) }
        call.resolve([:])
    }
}

import Foundation
import Capacitor
import Photos
import UIKit

// Promo videos in the iPhone app (bs-promo.html).
//
// The web view cannot save a file: the download link sent people to Safari, and
// the share menu opened from the page is refused once the video takes a few
// seconds to arrive. So the app downloads the file itself, then saves it to
// Photos or hands it to the share menu.
@objc(ApexMediaPlugin)
public class ApexMediaPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ApexMediaPlugin"
    public let jsName = "ApexMedia"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareVideo", returnType: CAPPluginReturnPromise)
    ]

    private func download(_ call: CAPPluginCall, then: @escaping (URL) -> Void) {
        guard let text = call.getString("url"), let url = URL(string: text),
              url.scheme == "https" else {
            call.reject("bad url", "bad_url")
            return
        }
        // Only a plain file name: nothing that could leave the folder.
        var name = (call.getString("filename") ?? "apex-video.mp4") as NSString
        name = name.lastPathComponent as NSString
        let fileName = name.pathExtension.lowercased() == "mp4" ? name as String : "apex-video.mp4"
        URLSession.shared.downloadTask(with: url) { temp, response, error in
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            guard let temp = temp, error == nil, status == 200 else {
                call.reject("download failed (\(status))", "download")
                return
            }
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("apex-promo", isDirectory: true)
            let file = folder.appendingPathComponent(fileName)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try? FileManager.default.removeItem(at: file)
                try FileManager.default.moveItem(at: temp, to: file)
            } catch {
                call.reject("could not keep the file", "file")
                return
            }
            then(file)
        }.resume()
    }

    // The Photos permission question and some share menu actions resign the
    // scene. Without this the lock cover would come up over them. Backgrounding
    // the app still covers it (SceneDelegate.sceneDidEnterBackground).
    private func holdCover(_ hold: Bool) {
        DispatchQueue.main.async { ApexLockCover.shared.setSignInInFlight(hold) }
    }

    @objc func saveVideo(_ call: CAPPluginCall) {
        download(call) { file in
            self.holdCover(true)
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                guard status == .authorized || status == .limited else {
                    self.holdCover(false)
                    call.reject("not allowed", "denied")
                    return
                }
                PHPhotoLibrary.shared().performChanges({
                    _ = PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: file)
                }, completionHandler: { ok, _ in
                    self.holdCover(false)
                    try? FileManager.default.removeItem(at: file)
                    if ok { call.resolve() } else { call.reject("could not save", "save") }
                })
            }
        }
    }

    @objc func shareVideo(_ call: CAPPluginCall) {
        download(call) { file in
            DispatchQueue.main.async {
                guard var top = self.bridge?.viewController else {
                    call.reject("no screen", "screen")
                    return
                }
                while let next = top.presentedViewController { top = next }
                let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                sheet.popoverPresentationController?.sourceView = top.view
                sheet.popoverPresentationController?.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 1, height: 1)
                sheet.completionWithItemsHandler = { _, completed, _, _ in
                    self.holdCover(false)
                    call.resolve(["completed": completed])
                }
                self.holdCover(true)
                top.present(sheet, animated: true)
            }
        }
    }
}

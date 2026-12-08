import Foundation
import UIKit
import StoreKit
import Capacitor

// Apple in app purchase for the Business System subscription (StoreKit 2), used by app-subscribe.js.
//
// This plugin never decides that anyone has paid. It hands Apple's signed transaction to the web layer, which sends
// it to the Worker, and it marks a transaction finished only when the web layer says the Worker accepted it. An
// unfinished transaction stays with Apple and is offered again at every start.
@objc(ApexStorePlugin)
public class ApexStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ApexStorePlugin"
    public let jsName = "ApexStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "storefront", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "products", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "entitlements", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unfinished", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openUrl", returnType: CAPPluginReturnPromise)
    ]

    private var updates: Task<Void, Never>?

    // Renewals, approvals from a parent and purchases made outside this screen arrive here while the app runs.
    override public func load() {
        updates = Task.detached { [weak self] in
            for await result in Transaction.updates {
                if let item = ApexStorePlugin.signed(result) {
                    self?.notifyListeners("transaction", data: item, retainUntilConsumed: true)
                }
            }
        }
    }

    deinit { updates?.cancel() }

    // Only a transaction that passes Apple's check on the phone is passed on. The Worker checks it again.
    private static func signed(_ result: VerificationResult<Transaction>) -> [String: Any]? {
        guard case .verified(let transaction) = result else { return nil }
        return ["signedTransaction": result.jwsRepresentation, "transactionId": String(transaction.id), "productId": transaction.productID]
    }

    @objc func storefront(_ call: CAPPluginCall) {
        Task {
            let country = await Storefront.current?.countryCode
            call.resolve(["country": country ?? ""])
        }
    }

    @objc func products(_ call: CAPPluginCall) {
        let ids = call.getArray("ids", String.self) ?? []
        Task {
            do {
                let found = try await Product.products(for: ids)
                call.resolve(["products": found.map { ["id": $0.id, "displayPrice": $0.displayPrice, "displayName": $0.displayName] }])
            } catch {
                call.reject("products: \(error.localizedDescription)")
            }
        }
    }

    // appAccountToken is the business's own token from the Worker: it is how Apple's signed notices name the business.
    @objc func purchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"),
              let tokenText = call.getString("appAccountToken"),
              let token = UUID(uuidString: tokenText) else {
            call.reject("purchase needs a productId and an appAccountToken")
            return
        }
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [productId]).first else {
                    call.reject("no such product")
                    return
                }
                let outcome = try await product.purchase(options: [.appAccountToken(token)])
                switch outcome {
                case .success(let result):
                    guard var item = ApexStorePlugin.signed(result) else {
                        call.reject("the purchase did not pass Apple's check")
                        return
                    }
                    item["status"] = "success"
                    call.resolve(item)
                case .userCancelled:
                    call.resolve(["status": "cancelled"])
                case .pending:
                    call.resolve(["status": "pending"])
                @unknown default:
                    call.resolve(["status": "pending"])
                }
            } catch {
                call.reject("purchase: \(error.localizedDescription)")
            }
        }
    }

    private func currentList() async -> [[String: Any]] {
        var out: [[String: Any]] = []
        for await result in Transaction.currentEntitlements {
            if let item = ApexStorePlugin.signed(result) { out.append(item) }
        }
        return out
    }

    // Restore purchases: ask Apple again (it may ask the person to sign in), then answer what they own.
    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                call.resolve(["transactions": await currentList()])
            } catch {
                call.reject("restore: \(error.localizedDescription)")
            }
        }
    }

    @objc func entitlements(_ call: CAPPluginCall) {
        Task { call.resolve(["transactions": await currentList()]) }
    }

    @objc func unfinished(_ call: CAPPluginCall) {
        Task {
            var out: [[String: Any]] = []
            for await result in Transaction.unfinished {
                if let item = ApexStorePlugin.signed(result) { out.append(item) }
            }
            call.resolve(["transactions": out])
        }
    }

    @objc func finish(_ call: CAPPluginCall) {
        guard let text = call.getString("transactionId"), let id = UInt64(text) else {
            call.reject("finish needs a transactionId")
            return
        }
        Task {
            for await result in Transaction.unfinished {
                if case .verified(let transaction) = result, transaction.id == id {
                    await transaction.finish()
                }
            }
            call.resolve()
        }
    }

    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.bridge?.viewController?.view.window?.windowScene else {
                call.reject("no window")
                return
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject("manage subscriptions: \(error.localizedDescription)")
            }
        }
    }

    // The card page and the legal pages open in Safari, never inside the app. https only.
    @objc func openUrl(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), let url = URL(string: text), url.scheme == "https" else {
            call.reject("openUrl needs an https address")
            return
        }
        Task { @MainActor in
            UIApplication.shared.open(url, options: [:]) { opened in
                if opened { call.resolve() } else { call.reject("could not open Safari") }
            }
        }
    }
}

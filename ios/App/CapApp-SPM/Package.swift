// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.5.0"),
        .package(name: "AparajitaCapacitorBiometricAuth", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@aparajita/capacitor-biometric-auth"),
        .package(name: "CapacitorFirebaseAuthentication", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@capacitor-firebase/authentication"),
        .package(name: "CapacitorApp", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@capacitor/app"),
        .package(name: "CapacitorBrowser", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@capacitor/browser"),
        .package(name: "CapacitorPreferences", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@capacitor/preferences"),
        .package(name: "CapacitorPushNotifications", path: "../../../../apex-wt-apex-inbox-everything/node_modules/@capacitor/push-notifications")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "AparajitaCapacitorBiometricAuth", package: "AparajitaCapacitorBiometricAuth"),
                .product(name: "CapacitorFirebaseAuthentication", package: "CapacitorFirebaseAuthentication"),
                .product(name: "CapacitorApp", package: "CapacitorApp"),
                .product(name: "CapacitorBrowser", package: "CapacitorBrowser"),
                .product(name: "CapacitorPreferences", package: "CapacitorPreferences"),
                .product(name: "CapacitorPushNotifications", package: "CapacitorPushNotifications")
            ]
        )
    ]
)

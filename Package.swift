// swift-tools-version: 6.0
import PackageDescription

// React Native resolves library manifests through
// build/generated/autolinking/libs/<library> in the host iOS project.
let reactHeaders: [Target.Dependency] = [
    .product(name: "ReactHeaders", package: "ReactNative"),
    .product(name: "ReactNativeHeaders", package: "ReactNative"),
    .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
    .product(name: "ReactAppHeaders", package: "React-GeneratedCode")
]

let package = Package(
    name: "AppactorReactNative",
    platforms: [.iOS(.v16)],
    products: [
        .library(name: "AppactorReactNative", targets: ["AppactorReactNative", "AppactorReactNativeAdapter"])
    ],
    dependencies: [
        .package(name: "ReactNative", path: "../../../../xcframeworks"),
        .package(name: "React-GeneratedCode", path: "../../../ios"),
        .package(url: "https://github.com/appactor/appactor-ios-sdk.git", exact: "0.1.19")
    ],
    targets: [
        .target(
            name: "AppactorReactNative",
            dependencies: reactHeaders + [
                .product(name: "AppActorPlugin", package: "appactor-ios-sdk")
            ],
            path: "ios",
            exclude: ["Adapter"],
            sources: ["AppactorReactNative.swift", "StartupEvents.swift"],
            resources: [.copy("PrivacyInfo.xcprivacy")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .target(
            name: "AppactorReactNativeAdapter",
            dependencies: reactHeaders,
            path: "ios/Adapter",
            publicHeadersPath: "include",
            cxxSettings: [
                .define("RCT_NEW_ARCH_ENABLED", to: "1"),
                .define("DEBUG", .when(configuration: .debug)),
                .define("NDEBUG", .when(configuration: .release))
            ]
        )
    ],
    cxxLanguageStandard: .cxx20
)

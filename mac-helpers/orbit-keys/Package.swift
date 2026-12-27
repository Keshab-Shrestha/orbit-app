// swift-tools-version:5.9
// orbit-keys: global push-to-talk hotkeys and typing into the front app, for Orbit.app.
// Line JSON on stdio (see README.md). OrbitKeysCore holds all logic and needs no permission, so it is unit-tested.
// Only the executable touches CGEventTap, Carbon, Accessibility and the pasteboard. No third-party packages.
import PackageDescription

let package = Package(
    name: "orbit-keys",
    platforms: [.macOS(.v13)],
    products: [.executable(name: "orbit-keys", targets: ["orbit-keys"])],
    targets: [
        .target(name: "OrbitKeysCore"),
        .executableTarget(name: "orbit-keys", dependencies: ["OrbitKeysCore"]),
        .testTarget(name: "OrbitKeysCoreTests", dependencies: ["OrbitKeysCore"]),
    ]
)

// swift-tools-version:5.9
import PackageDescription
let package = Package(
    name: "orbit-screen", platforms: [.macOS(.v13)],
    products: [.executable(name: "orbit-screen", targets: ["orbit-screen"])],
    targets: [.target(name: "OrbitScreenCore"),
              .executableTarget(name: "orbit-screen", dependencies: ["OrbitScreenCore"]),
              .testTarget(name: "OrbitScreenCoreTests", dependencies: ["OrbitScreenCore"])])

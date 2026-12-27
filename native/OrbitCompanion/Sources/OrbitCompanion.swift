import SwiftUI
import VisionKit
import WebKit
import AVFAudio

@main
struct OrbitCompanion: App {
    var body: some Scene { WindowGroup { Companion() } }
}

private func privateOrigin(_ url: URL) -> Bool {
    url.scheme == "https" && url.host?.hasSuffix(".ts.net") == true &&
        url.port == 10000 && url.user == nil && url.password == nil && url.query == nil
}

private struct Companion: View {
    @AppStorage("pairedHome") private var home = ""
    @Environment(\.scenePhase) private var phase
    @State private var pairing: URL?
    @State private var scan = false
    @State private var forget = false
    @State private var problem = ""
    @State private var generation = 0
    @State private var clearing = false

    var body: some View {
        VStack(spacing: 0) {
            if let url = pairing ?? URL(string:home), privateOrigin(url) {
                HStack {
                    Text(url.host ?? "Orbit").font(.caption).lineLimit(1)
                    Spacer()
                    Button("Reconnect") { generation += 1; problem = "" }
                    Menu {
                        Button("Forget this Mac", role:.destructive) { forget = true }
                    } label: { Image(systemName:"ellipsis.circle").frame(width:44,height:44) }
                }.padding(.horizontal)
                Workspace(url:url, home:$home, pairing:$pairing, problem:$problem)
                    .id(generation)
                    .privacySensitive()
                    .overlay { if phase != .active { Color.black } }
            } else {
                Spacer()
                Image(systemName:"circle.hexagongrid.fill").font(.system(size:56)).foregroundStyle(.mint)
                Text("Connect to Orbit").font(.title2.bold()).padding()
                Text("On your Mac, open Connect iPhone and choose Companion. Keep Tailscale connected on both devices.")
                    .multilineTextAlignment(.center).foregroundStyle(.secondary).padding()
                Button("Scan pairing code") {
                    guard DataScannerViewController.isSupported && DataScannerViewController.isAvailable else {
                        problem = "Camera unavailable. Check camera access or use Safari pairing."
                        return
                    }
                    problem = ""; scan = true
                }.buttonStyle(.borderedProminent).disabled(clearing)
                Spacer()
            }
            if !problem.isEmpty { Text(problem).font(.footnote).padding().accessibilityLabel(problem) }
        }
        .preferredColorScheme(.dark)
        .sheet(isPresented:$scan) {
            NavigationStack {
                Scanner { value in
                    scan = false
                    guard let url = URL(string:value), privateOrigin(url), url.path == "/__orbit/iphone",
                          url.fragment?.wholeMatch(of:/[a-f0-9]{64}/) != nil else {
                        problem = "Scan the Companion code from your own Mac."; return
                    }
                    pairing = url
                }.navigationTitle("Scan Orbit QR").toolbar { Button("Cancel") { scan = false } }
            }
        }
        .confirmationDialog("Forget this Mac? Revoke Companion access separately on your Mac.",isPresented:$forget,titleVisibility:.visible) {
            Button("Forget Mac", role:.destructive) {
                home = ""; pairing = nil; problem = ""; clearing = true
                WKWebsiteDataStore.default().removeData(ofTypes:WKWebsiteDataStore.allWebsiteDataTypes(),modifiedSince:.distantPast) { clearing = false }
            }
        }
    }
}

private struct Scanner: UIViewControllerRepresentable {
    let accept: (String)->Void
    class Reader: NSObject, DataScannerViewControllerDelegate {
        var accept: ((String)->Void)?
        func dataScanner(_ scanner:DataScannerViewController,didAdd items:[RecognizedItem],allItems:[RecognizedItem]) {
            guard let accept else { return }
            for item in items {
                if case .barcode(let code) = item, let text = code.payloadStringValue {
                    self.accept = nil; scanner.stopScanning(); accept(text); return
                }
            }
        }
    }
    func makeCoordinator() -> Reader { let reader = Reader(); reader.accept = accept; return reader }
    func makeUIViewController(context:Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes:[.barcode(symbologies:[.qr])])
        scanner.delegate = context.coordinator
        Task { @MainActor in
            do { try scanner.startScanning() } catch { context.coordinator.accept?("") }
        }
        return scanner
    }
    func updateUIViewController(_ scanner:DataScannerViewController,context:Context) {}
}

private struct Workspace: UIViewRepresentable {
    let url:URL
    @Binding var home:String
    @Binding var pairing:URL?
    @Binding var problem:String
    @MainActor class Delegate: NSObject, WKNavigationDelegate {
        let owner:Workspace
        weak var web:WKWebView?
        init(_ owner:Workspace) {
            self.owner = owner
            super.init()
            NotificationCenter.default.addObserver(self, selector:#selector(interrupt), name:AVAudioSession.interruptionNotification, object:nil)
            NotificationCenter.default.addObserver(self, selector:#selector(interrupt), name:UIApplication.didEnterBackgroundNotification, object:nil)
            NotificationCenter.default.addObserver(self, selector:#selector(routeChanged(_:)), name:AVAudioSession.routeChangeNotification, object:nil)
        }
        @objc func routeChanged(_ notification: Notification) {
            guard let code = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: code),
                  reason == .oldDeviceUnavailable || reason == .newDeviceAvailable else { return }
            interrupt()
        }
        @objc func interrupt() {
            web?.setMicrophoneCaptureState(.none)
            web?.evaluateJavaScript("window.dispatchEvent(new Event('orbit-audio-interrupted'))",completionHandler:nil)
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            owner.problem = "Workspace interrupted. Reconnect and review the last action before retrying."
        }
        func webView(_ webView: WKWebView, decidePolicyFor action:WKNavigationAction, decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
            guard let target = action.request.url, target.scheme == "https", target.host == owner.url.host,
                  target.port == 10000, target.user == nil, target.password == nil else { decisionHandler(.cancel); return }
            decisionHandler(.allow)
        }
        func webView(_ webView:WKWebView, didFinish navigation:WKNavigation!) {
            guard let page = webView.url, page.host == owner.url.host, privateOrigin(page), page.path == "/" else { return }
            owner.problem = ""; owner.home = page.absoluteString; owner.pairing = nil
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { owner.problem = "Workspace unavailable. Check the connection and reconnect." }
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as NSError).code != NSURLErrorCancelled { owner.problem = "Check Tailscale and your Mac, then reconnect." }
        }
    }
    func makeCoordinator()->Delegate { Delegate(self) }
    func makeUIView(context:Context)->WKWebView {
        let view = WKWebView()
        view.navigationDelegate = context.coordinator
        context.coordinator.web = view
        view.load(URLRequest(url:url))
        return view
    }
    func updateUIView(_ view:WKWebView,context:Context) {}
}

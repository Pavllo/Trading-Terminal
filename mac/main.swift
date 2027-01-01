// The Mac app: starts the local service, shows its page in a window of its own, and stops the service on quit.
// Built by "npm run app" (mac/build.mjs).
import Cocoa
import UniformTypeIdentifiers
import UserNotifications
import WebKit

let port = ProcessInfo.processInfo.environment["PULSE_PORT"].flatMap { Int($0) } ?? 8424
let home = URL(string: "http://127.0.0.1:\(port)/")!
let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
let experts = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
  "Library/Application Support/net.metaquotes.wine.metatrader5/drive_c/Program Files/MetaTrader 5/MQL5/Experts", isDirectory: true)
let logFile = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Pulse Charts.log")

func isOwn(_ url: URL) -> Bool { url.scheme == "http" && url.host == "127.0.0.1" && url.port == port }
func openOutside(_ url: URL) { if url.scheme == "https" || url.scheme == "http" { NSWorkspace.shared.open(url) } }

// MARK: - Service

/// The Node service inside the app. It is used from elsewhere when it already runs, for example in a Terminal window.
final class Service {
  enum Found { case same, other, nothing }
  private var process: Process?
  private var input: Pipe? // the service stops when this closes, so it never outlives the app
  private var startedAt = Date.distantPast
  private var stopping = false
  private var watch: Timer?

  func look(_ done: @escaping (Found) -> Void) {
    var request = URLRequest(url: home.appendingPathComponent("api/app"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 3)
    request.httpShouldHandleCookies = false
    URLSession.shared.dataTask(with: request) { data, response, _ in
      let reply = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      let found: Found = response == nil ? .nothing : reply?["name"] as? String == "Pulse Charts" && reply?["version"] as? String == version ? .same : .other
      DispatchQueue.main.async { done(found) }
    }.resume()
  }

  /// Calls back with nil once the service answers, or with what went wrong.
  func start(_ done: @escaping (String?) -> Void) {
    look { found in
      switch found {
      case .same: self.keepWatch(); done(nil)
      case .other: done("Another program already uses port \(port). If an older Pulse Charts runs in a Terminal window, close that window first.")
      case .nothing:
        if let problem = self.launch() { return done(problem) }
        self.wait(until: Date().addingTimeInterval(20), done)
      }
    }
  }

  private func launch() -> String? {
    guard let resources = Bundle.main.resourceURL else { return "The app is incomplete." }
    let p = Process(), pipe = Pipe()
    p.executableURL = resources.appendingPathComponent("node")
    p.arguments = [resources.appendingPathComponent("service/dist/server/index.js").path]
    p.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
    p.environment = ProcessInfo.processInfo.environment.merging(["PULSE_APP": "1", "PULSE_PORT": String(port)]) { $1 }
    FileManager.default.createFile(atPath: logFile.path, contents: nil)
    if let log = try? FileHandle(forWritingTo: logFile) { p.standardOutput = log; p.standardError = log }
    p.standardInput = pipe
    p.terminationHandler = { _ in DispatchQueue.main.async { self.ended() } }
    do { try p.run() } catch { return error.localizedDescription }
    process = p
    input = pipe
    startedAt = Date()
    return nil
  }

  private func wait(until end: Date, _ done: @escaping (String?) -> Void) {
    look { found in
      if found == .same { return done(nil) }
      if self.process == nil || Date() > end { return done("The service did not start. Help › Show Log has the details.") }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self.wait(until: end, done) }
    }
  }

  /// Starts again after a crash, but not over and over.
  private func ended() {
    process = nil
    input = nil
    if !stopping && Date().timeIntervalSince(startedAt) > 10 { _ = launch() }
  }

  /// A service that runs elsewhere can be closed there. Then the app starts its own.
  private func keepWatch() {
    watch = Timer.scheduledTimer(withTimeInterval: 3, repeats: true) { timer in
      self.look { found in
        guard found == .nothing, self.process == nil, !self.stopping else { return }
        timer.invalidate()
        _ = self.launch()
      }
    }
  }

  func stop() {
    stopping = true
    guard let p = process, p.isRunning else { return }
    p.terminate()
    p.waitUntilExit()
  }
}

// MARK: - Window

/// One window with the charts. The page opens more of them for other workspaces.
final class Page: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let window: NSWindow
  let web: WKWebView
  let isMain: Bool
  private var loads: [ObjectIdentifier: URL] = [:]
  private var hideLater = false

  init(_ configuration: WKWebViewConfiguration, main: Bool) {
    isMain = main
    let screen = NSScreen.main?.visibleFrame.size ?? NSSize(width: 1440, height: 900)
    let size = NSSize(width: min(1500, screen.width * 0.92), height: min(960, screen.height * 0.92))
    window = NSWindow(contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: configuration)
    super.init()
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsMagnification = false
    web.underPageBackgroundColor = .black
    window.title = "Pulse Charts"
    window.minSize = NSSize(width: 420, height: 420)
    window.titlebarAppearsTransparent = true
    window.isReleasedWhenClosed = false
    window.isRestorable = false
    window.tabbingMode = .disallowed
    window.collectionBehavior = .fullScreenPrimary
    window.contentView = web
    window.delegate = self
    color(.black)
    window.center()
    if main { window.setFrameAutosaveName("main") }
  }

  /// The title bar follows the chart theme.
  func color(_ c: NSColor) {
    let rgb = c.usingColorSpace(.sRGB) ?? .black
    window.backgroundColor = c
    web.underPageBackgroundColor = c
    window.appearance = NSAppearance(named: 0.299 * rgb.redComponent + 0.587 * rgb.greenComponent + 0.114 * rgb.blueComponent > 0.55 ? .aqua : .darkAqua)
  }
  func show() {
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
  }
  func alert(_ text: String, _ detail: String) {
    let a = NSAlert()
    a.messageText = text
    a.informativeText = detail
    a.beginSheetModal(for: window)
  }

  // The main window only hides, so that alerts and practice trades stay watched until the app quits.
  func windowShouldClose(_ sender: NSWindow) -> Bool {
    guard isMain else { return true }
    hideLater = window.styleMask.contains(.fullScreen)
    if hideLater { window.toggleFullScreen(nil) } else { window.orderOut(nil) }
    return false
  }
  func windowDidExitFullScreen(_ notification: Notification) {
    if hideLater { window.orderOut(nil) }
    hideLater = false
  }
  func windowWillClose(_ notification: Notification) {
    web.load(URLRequest(url: URL(string: "about:blank")!)) // lets the page save
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { app.pages.removeAll { $0 === self } }
  }

  // Only the app's own page opens here. Everything else goes to the normal browser.
  func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    if action.shouldPerformDownload { return decisionHandler(.download) }
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    if isOwn(url) || ["about", "blob", "data"].contains(url.scheme ?? "") { return decisionHandler(.allow) }
    if action.navigationType == .linkActivated { openOutside(url) }
    decisionHandler(.cancel)
  }
  func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    decisionHandler(response.canShowMIMEType ? .allow : .download)
  }
  func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    guard let url = action.request.url else { return nil }
    guard isOwn(url) else { openOutside(url); return nil }
    let page = Page(configuration, main: false)
    page.window.cascadeTopLeft(from: NSPoint(x: window.frame.minX + 28, y: window.frame.maxY - 28))
    app.pages.append(page)
    page.show()
    return page.web
  }
  func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    guard (error as NSError).domain == NSURLErrorDomain, (error as NSError).code != NSURLErrorCancelled else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { web.load(URLRequest(url: home)) }
  }
  func webViewWebContentProcessDidTerminate(_ web: WKWebView) { web.load(URLRequest(url: home)) }

  // Questions from the page
  func webView(_ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }
  func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
    decisionHandler(origin.host == "127.0.0.1" && type == .microphone ? .grant : .deny) // macOS still asks the first time
  }

  // Files: fetched first, then the person picks the place.
  func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func webView(_ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void) {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    loads[ObjectIdentifier(download)] = folder.appendingPathComponent(name)
    completionHandler(loads[ObjectIdentifier(download)])
  }
  func downloadDidFinish(_ download: WKDownload) {
    guard let file = loads.removeValue(forKey: ObjectIdentifier(download)) else { return }
    #if CHECK
    if Check.took(file) { return }
    #endif
    let files = FileManager.default, panel = NSSavePanel(), isExpert = file.pathExtension == "mq5" && files.fileExists(atPath: experts.path)
    panel.nameFieldStringValue = file.lastPathComponent
    panel.canCreateDirectories = true
    if isExpert { panel.directoryURL = experts }
    panel.beginSheetModal(for: window) { answer in
      defer { try? files.removeItem(at: file.deletingLastPathComponent()) }
      guard answer == .OK, let target = panel.url else { return }
      do {
        if files.fileExists(atPath: target.path) { _ = try files.replaceItemAt(target, withItemAt: file) } else { try files.moveItem(at: file, to: target) }
      } catch { self.alert("The file was not saved.", error.localizedDescription) }
    }
  }
  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    loads.removeValue(forKey: ObjectIdentifier(download))
    alert("The file was not saved.", error.localizedDescription)
  }
}

// MARK: - App

final class App: NSObject, NSApplicationDelegate, WKScriptMessageHandlerWithReply, UNUserNotificationCenterDelegate {
  let service = Service()
  var pages: [Page] = []
  private var activity: NSObjectProtocol?
  private var asked: [String: WKWebView] = [:] // which window a notification came from
  var main: Page { pages.first { $0.isMain }! }

  func applicationDidFinishLaunching(_ notification: Notification) {
    menus()
    // Prices have to keep coming while the window is behind others, or an alert would be late.
    activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Watching prices for alerts")
    UNUserNotificationCenter.current().delegate = self
    let configuration = WKWebViewConfiguration()
    configuration.preferences.isElementFullscreenEnabled = true
    configuration.mediaTypesRequiringUserActionForPlayback = [] // alert sounds
    if #available(macOS 14, *) { configuration.preferences.inactiveSchedulingPolicy = .none }
    configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "pulse")
    pages = [Page(configuration, main: true)]
    main.show()
    NSApp.activate(ignoringOtherApps: true)
    begin()
  }
  private func begin() {
    service.start { problem in
      guard let problem else {
        self.main.web.load(URLRequest(url: home))
        #if CHECK
        Check.run(self.main)
        #endif
        return
      }
      let a = NSAlert()
      a.messageText = "Pulse Charts could not start."
      a.informativeText = problem
      a.addButton(withTitle: "Try Again")
      a.addButton(withTitle: "Quit")
      a.beginSheetModal(for: self.main.window) { if $0 == .alertFirstButtonReturn { self.begin() } else { NSApp.terminate(nil) } }
    }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { main.show() }
    return true
  }
  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    for p in pages { p.web.load(URLRequest(url: URL(string: "about:blank")!)) } // lets the pages save
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { NSApp.reply(toApplicationShouldTerminate: true) }
    return .terminateLater
  }
  func applicationWillTerminate(_ notification: Notification) { service.stop() }

  // What the page asks for (src/native.ts)
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
    guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == "127.0.0.1", message.frameInfo.securityOrigin.port == port,
      let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return replyHandler(nil, "Not allowed") }
    let center = UNUserNotificationCenter.current()
    switch kind {
    case "hello":
      center.getNotificationSettings { s in
        let permission = s.authorizationStatus == .denied ? "denied" : s.authorizationStatus == .notDetermined ? "default" : "granted"
        DispatchQueue.main.async { replyHandler(["permission": permission, "experts": FileManager.default.fileExists(atPath: experts.path)], nil) }
      }
    case "color":
      if let page = pages.first(where: { $0.web === message.webView }), let hex = body["color"] as? String, let n = Int(hex.dropFirst(), radix: 16) {
        page.color(NSColor(srgbRed: CGFloat(n >> 16 & 255) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1))
      }
      replyHandler(nil, nil)
    case "ask":
      center.requestAuthorization(options: [.alert]) { ok, _ in DispatchQueue.main.async { replyHandler(ok ? "granted" : "denied", nil) } }
    case "notify":
      let content = UNMutableNotificationContent(), id = body["id"] as? String ?? UUID().uuidString
      content.title = body["title"] as? String ?? "Pulse Charts"
      content.body = body["body"] as? String ?? ""
      asked[id] = message.webView
      center.add(UNNotificationRequest(identifier: id, content: content, trigger: nil)) { error in DispatchQueue.main.async { replyHandler(nil, error?.localizedDescription) } }
    default: replyHandler(nil, "Unknown request")
    }
  }
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list]) // the page makes the sound
  }
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    let id = response.notification.request.identifier
    DispatchQueue.main.async {
      NSApp.activate(ignoringOtherApps: true)
      let web = self.asked.removeValue(forKey: id)
      (self.pages.first { $0.web === web } ?? self.main).show()
      web?.callAsyncJavaScript("dispatchEvent(new CustomEvent('pulse-notice', { detail: id }))", arguments: ["id": id], in: nil, in: .page)
      done()
    }
  }

  // Menus. The page gets every key first, and a menu only what the page leaves over.
  private func menus() {
    let bar = NSMenu()
    func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let m = NSMenu(title: title), holder = NSMenuItem()
      items.forEach(m.addItem)
      holder.submenu = m
      bar.addItem(holder)
      return m
    }
    func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, _ target: AnyObject? = nil) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      i.target = target
      return i
    }
    _ = menu("Pulse Charts", [
      item("About Pulse Charts", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
      item("Hide Pulse Charts", #selector(NSApplication.hide(_:)), "h"), item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))), .separator(), item("Quit Pulse Charts", #selector(NSApplication.terminate(_:)), "q"),
    ])
    _ = menu("Edit", [
      item("Undo", Selector(("undo:")), "z"), item("Redo", Selector(("redo:")), "z", [.command, .shift]), .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"), item("Copy", #selector(NSText.copy(_:)), "c"), item("Paste", #selector(NSText.paste(_:)), "v"), item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    _ = menu("View", [
      item("Reload", #selector(reload), "r", .command, self), .separator(),
      item("Actual Size", #selector(zoomReset), "0", .command, self), item("Zoom In", #selector(zoomIn), "+", .command, self), item("Zoom Out", #selector(zoomOut), "-", .command, self), .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    NSApp.windowsMenu = menu("Window", [
      item("Close", #selector(NSWindow.performClose(_:)), "w"), item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoom", #selector(NSWindow.performZoom(_:))), .separator(),
      item("Show Charts", #selector(showMain), "1", .command, self),
    ])
    NSApp.helpMenu = menu("Help", [item("Show Log", #selector(showLog), "", .command, self)])
    NSApp.mainMenu = bar
  }
  private var front: WKWebView { (pages.first { $0.window.isKeyWindow } ?? main).web }
  @objc private func reload() { front.reload() }
  @objc private func zoomReset() { front.pageZoom = 1 }
  @objc private func zoomIn() { front.pageZoom = min(2, front.pageZoom + 0.1) }
  @objc private func zoomOut() { front.pageZoom = max(0.5, front.pageZoom - 0.1) }
  @objc private func showMain() { main.show() }
  @objc private func showLog() { NSWorkspace.shared.open(logFile) }
}

let app = App()
NSApplication.shared.setActivationPolicy(.regular)
NSApplication.shared.delegate = app
NSApplication.shared.run()

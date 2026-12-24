// A WebKit window that takes one JSON command per line on stdin and answers each
// with one JSON line on stdout. It gets real mouse and key events, so the app
// behaves as it does for a person. It stays outside of the screen.
import AppKit
import ImageIO
import UniformTypeIdentifiers
import WebKit

setbuf(stdout, nil)
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
// macOS slows down programs that nobody can see.
let awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .latencyCritical], reason: "Takes pictures")

final class KeyWindow: NSWindow {
  override var canBecomeKey: Bool { true }
  override var isKeyWindow: Bool { true }
  override var isMainWindow: Bool { true }
}

func reply(_ id: Any, _ value: Any?) {
  let answer: [String: Any] = ["id": id, "result": value ?? NSNull()]
  let data = (try? JSONSerialization.data(withJSONObject: answer)) ?? Data("{\"id\":\(id),\"result\":null}".utf8)
  print(String(data: data, encoding: .utf8)!)
}

final class Window: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
  var window: KeyWindow!
  var web: WKWebView!
  var size = CGSize.zero
  var mouse = CGPoint.zero
  var down = false
  var loaded: (() -> Void)?
  var recorder: Recorder?
  // The frames of embedded previews, which only a script of their own can reach.
  var frames: [WKFrameInfo] = []

  func open(_ width: Double, _ height: Double) {
    size = CGSize(width: width, height: height)
    let config = WKWebViewConfiguration()
    // A private store can't keep attachments, so this is a real one, in the home folder that take.mjs gives.
    config.websiteDataStore = WKWebsiteDataStore(forIdentifier: UUID())
    // A page that WebKit keeps for "back" would still hold the database of the app.
    config.preferences.setValue(false, forKey: "usesPageCache")
    config.userContentController.add(self, name: "frame")
    config.userContentController.addUserScript(
      WKUserScript(source: "webkit.messageHandlers.frame.postMessage(1)", injectionTime: .atDocumentEnd, forMainFrameOnly: false))
    web = WKWebView(frame: CGRect(origin: .zero, size: size), configuration: config)
    web.navigationDelegate = self
    // A covered window would stop drawing.
    let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
    if web.responds(to: occlusion) {
      typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
      unsafeBitCast(web.method(for: occlusion), to: Setter.self)(web, occlusion, false)
    }
    window = KeyWindow(
      contentRect: CGRect(x: -6000, y: 0, width: width, height: height), styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = web
    // Keep it in its place when you change the desktop. A window that moves can make the page tremble in the film.
    window.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    window.acceptsMouseMovedEvents = true
    window.orderFrontRegardless()
    window.makeFirstResponder(web)
    // WebKit applies :hover only in an active window. Say so without taking the focus.
    for name in [NSWindow.didBecomeKeyNotification, NSWindow.didBecomeMainNotification] {
      NotificationCenter.default.post(name: name, object: window)
    }
  }

  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
    if !message.frameInfo.isMainFrame { frames.append(message.frameInfo) }
  }
  func webView(_: WKWebView, didFinish _: WKNavigation!) {
    loaded?()
    loaded = nil
  }

  func send(_ type: NSEvent.EventType, clicks: Int = 1, flags: NSEvent.ModifierFlags = []) {
    recorder?.point(mouse, down: down)
    let event = NSEvent.mouseEvent(
      with: type, location: NSPoint(x: mouse.x, y: size.height - mouse.y), modifierFlags: flags,
      timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0,
      clickCount: clicks, pressure: type == .leftMouseUp || type == .mouseMoved ? 0 : 1)!
    switch type {
    case .mouseMoved: _ = web.perform(NSSelectorFromString("_simulateMouseMove:"), with: event)
    case .leftMouseDown: web.mouseDown(with: event)
    case .leftMouseUp: web.mouseUp(with: event)
    case .leftMouseDragged: web.mouseDragged(with: event)
    case .rightMouseDown: web.rightMouseDown(with: event)
    case .rightMouseUp: web.rightMouseUp(with: event)
    default: break
    }
  }

  func key(_ characters: String, _ code: UInt16, _ flags: NSEvent.ModifierFlags) {
    for type in [NSEvent.EventType.keyDown, .keyUp] {
      let event = NSEvent.keyEvent(
        with: type, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
        windowNumber: window.windowNumber, context: nil, characters: characters, charactersIgnoringModifiers: characters,
        isARepeat: false, keyCode: code)!
      if type == .keyUp { web.keyUp(with: event) } else if flags.isDisjoint(with: [.command, .control]) || !web.performKeyEquivalent(with: event) {
        web.keyDown(with: event)
      }
    }
  }

  func shoot(_ path: String, _ area: CGRect?, _ scale: Double, _ done: @escaping (Any?) -> Void) {
    let config = WKSnapshotConfiguration()
    let rect = area ?? CGRect(origin: .zero, size: size)
    config.rect = rect
    config.snapshotWidth = NSNumber(value: rect.width * scale / (NSScreen.main?.backingScaleFactor ?? 2))
    web.takeSnapshot(with: config) { image, _ in
      guard let image = image?.cgImage(forProposedRect: nil, context: nil, hints: nil),
        let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)
      else { return done(["error": "no picture"]) }
      CGImageDestinationAddImage(file, image, nil)
      CGImageDestinationFinalize(file)
      done([image.width, image.height])
    }
  }
}

let view = Window()

// WebKit asks AppKit which buttons are held, and AppKit only knows the real mouse.
let pressed: @convention(block) (AnyObject) -> Int = { _ in view.down ? 1 : 0 }
method_setImplementation(
  class_getClassMethod(NSEvent.self, NSSelectorFromString("pressedMouseButtons"))!, imp_implementationWithBlock(pressed))

func handle(_ command: [String: Any]) {
  let id = command["id"] ?? 0
  func number(_ key: String) -> Double { (command[key] as? NSNumber)?.doubleValue ?? 0 }
  func text(_ key: String) -> String { command[key] as? String ?? "" }
  let held = text("mods")
  var flags: NSEvent.ModifierFlags = []
  for (name, flag) in [("cmd", NSEvent.ModifierFlags.command), ("shift", .shift), ("alt", .option), ("ctrl", .control)] where held.contains(name) {
    flags.insert(flag)
  }
  switch text("op") {
  case "open":
    view.open(number("w"), number("h"))
    reply(id, true)
  case "size":
    view.size = CGSize(width: number("w"), height: number("h"))
    view.window.setContentSize(view.size)
    view.web.frame = CGRect(origin: .zero, size: view.size)
    reply(id, true)
  case "theme":
    view.window.appearance = NSAppearance(named: text("name") == "dark" ? .darkAqua : .aqua)
    reply(id, true)
  case "load":
    view.frames = []
    view.loaded = { reply(id, true) }
    view.web.load(URLRequest(url: URL(string: text("url"))!))
  case "eval":
    view.web.callAsyncJavaScript(text("js"), arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let value): reply(id, value)
      case .failure(let error): reply(id, ["error": "\((error as NSError).userInfo)"])
      }
    }
  case "frames":
    for frame in view.frames { view.web.callAsyncJavaScript(text("js"), arguments: [:], in: frame, in: .page) { _ in } }
    reply(id, view.frames.count)
  case "move":
    view.mouse = CGPoint(x: number("x"), y: number("y"))
    view.send(view.down ? .leftMouseDragged : .mouseMoved, flags: flags)
    reply(id, true)
  case "down":
    view.down = true
    view.send(.leftMouseDown, clicks: max(1, Int(number("clicks"))), flags: flags)
    reply(id, true)
  case "up":
    view.down = false
    view.send(.leftMouseUp, clicks: max(1, Int(number("clicks"))), flags: flags)
    reply(id, true)
  case "right":
    view.send(.rightMouseDown)
    view.send(.rightMouseUp)
    reply(id, true)
  case "text":
    (view.web as NSResponder).insertText(text("text"))
    reply(id, true)
  case "key":
    view.key(text("chars"), UInt16(number("code")), flags)
    reply(id, true)
  case "shot":
    let area = (command["area"] as? [NSNumber])?.map(\.doubleValue)
    view.shoot(text("path"), area.map { CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }, number("scale")) { reply(id, $0) }
  case "record":
    do {
      view.recorder = try Recorder(
        window: view.window.windowNumber, size: view.size, bar: number("bar"), width: number("width"), file: text("path"),
        folder: text("folder"))
      reply(id, true)
    } catch { reply(id, ["error": "\(error)"]) }
  case "caption":
    view.recorder?.say(text("text"))
    reply(id, true)
  case "pointer":
    view.recorder?.show(pointer: text("name"))
    reply(id, true)
  case "pause":
    view.recorder?.pause { reply(id, true) }
  case "go":
    view.recorder?.go()
    reply(id, true)
  case "stop":
    view.recorder?.stop { reply(id, $0) }
  default: reply(id, ["error": "unknown command"])
  }
}

Thread.detachNewThread {
  while let line = readLine() {
    guard let command = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
    DispatchQueue.main.async { handle(command) }
  }
  exit(0)
}
app.run()

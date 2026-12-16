// =====================================================================
//  Opale — macOS side of the native bridge (interface/js/native-bridge.js).
//  Same messages as the Windows shell (native/main.cpp): floating windows,
//  screen eyedropper, clipboard monitor, global shortcuts, web panel,
//  file panels and safe "open with the system".
// =====================================================================
import Cocoa
import WebKit
import Carbon.HIToolbox
import UniformTypeIdentifiers

let referenceTopBand: CGFloat = 28      // the floating reference window is moved from here
let referenceEdge: CGFloat = 5          // thin sides and bottom: resize only
let referenceCorner: CGFloat = 18

func hexColor(_ text: String) -> NSColor? {
    let clean = text.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
    guard clean.count == 6, let value = UInt32(clean, radix: 16) else { return nil }
    return NSColor(srgbRed: CGFloat((value >> 16) & 0xff) / 255, green: CGFloat((value >> 8) & 0xff) / 255,
                   blue: CGFloat(value & 0xff) / 255, alpha: 1)
}

// ----------------------------------------------------------- window frame
enum FrameZone: String {
    case content, move, left, right, bottom, bottomLeft, bottomRight, top, topLeft, topRight
}

/// The border of a frameless window: drawn and handled by AppKit, so that it
/// works while the window is in the background and whatever the page does.
final class FrameView: NSView {
    weak var page: WKWebView?
    var isReference = false
    var color = NSColor(srgbRed: 0xfb / 255.0, green: 0xbf / 255.0, blue: 0x24 / 255.0, alpha: 1)
    var transparent = false
    private var dragStart = NSPoint.zero
    private var startFrame = NSRect.zero
    private var resizing = FrameZone.content

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }   // one click is enough to move it

    var topInset: CGFloat { isReference ? referenceTopBand : referenceEdge }

    override func layout() {
        super.layout()
        page?.frame = NSRect(x: referenceEdge, y: topInset,
                             width: max(0, bounds.width - referenceEdge * 2),
                             height: max(0, bounds.height - topInset - referenceEdge))
    }

    func zone(at point: NSPoint) -> FrameZone {
        let width = bounds.width, height = bounds.height
        let left = point.x < referenceEdge, right = point.x >= width - referenceEdge
        let bottom = point.y >= height - referenceEdge
        let cornerBottom = point.y >= height - referenceCorner
        // The reference window is never resized from its top: that band only moves it.
        if isReference && point.y < referenceTopBand { return .move }
        if !isReference && point.y < referenceEdge { return left ? .topLeft : (right ? .topRight : .top) }
        if (bottom || cornerBottom && (left || right)) && point.x < referenceCorner { return .bottomLeft }
        if (bottom || cornerBottom && (left || right)) && point.x >= width - referenceCorner { return .bottomRight }
        if bottom { return .bottom }
        if left { return .left }
        if right { return .right }
        return .content
    }

    override func draw(_ dirtyRect: NSRect) {
        (isReference ? color : windowBackground).setFill()
        let strips = [
            NSRect(x: 0, y: 0, width: bounds.width, height: topInset),
            NSRect(x: 0, y: bounds.height - referenceEdge, width: bounds.width, height: referenceEdge),
            NSRect(x: 0, y: topInset, width: referenceEdge, height: bounds.height - topInset - referenceEdge),
            NSRect(x: bounds.width - referenceEdge, y: topInset, width: referenceEdge, height: bounds.height - topInset - referenceEdge),
        ]
        for strip in strips { strip.fill() }
        guard isReference else { return }
        NSColor.black.withAlphaComponent(0.55).setFill()
        for offset in [-4, 2] as [CGFloat] {
            NSRect(x: (bounds.width - 46) / 2, y: referenceTopBand / 2 + offset, width: 46, height: 2).fill()
        }
    }

    override func resetCursorRects() {
        let width = bounds.width, height = bounds.height
        if isReference { addCursorRect(NSRect(x: 0, y: 0, width: width, height: referenceTopBand), cursor: .openHand) }
        addCursorRect(NSRect(x: 0, y: topInset, width: referenceEdge, height: height - topInset - referenceEdge), cursor: .resizeLeftRight)
        addCursorRect(NSRect(x: width - referenceEdge, y: topInset, width: referenceEdge, height: height - topInset - referenceEdge), cursor: .resizeLeftRight)
        addCursorRect(NSRect(x: 0, y: height - referenceEdge, width: width, height: referenceEdge), cursor: .resizeUpDown)
    }

    override func mouseDown(with event: NSEvent) {
        guard let window = window else { return }
        resizing = zone(at: convert(event.locationInWindow, from: nil))
        if resizing == .move { window.performDrag(with: event); resizing = .content; return }
        dragStart = NSEvent.mouseLocation
        startFrame = window.frame
    }

    override func mouseDragged(with event: NSEvent) {
        guard let window = window, resizing != .content else { return }
        let now = NSEvent.mouseLocation
        let dx = now.x - dragStart.x, dy = now.y - dragStart.y
        var frame = startFrame
        let minimum = NSSize(width: 240, height: 180)
        switch resizing {
        case .right, .bottomRight, .topRight: frame.size.width = max(minimum.width, startFrame.width + dx)
        case .left, .bottomLeft, .topLeft:
            frame.size.width = max(minimum.width, startFrame.width - dx)
            frame.origin.x = startFrame.maxX - frame.width
        default: break
        }
        switch resizing {
        case .bottom, .bottomLeft, .bottomRight:    // screen coordinates grow upwards
            frame.size.height = max(minimum.height, startFrame.height - dy)
            frame.origin.y = startFrame.maxY - frame.height
        case .top, .topLeft, .topRight: frame.size.height = max(minimum.height, startFrame.height + dy)
        default: break
        }
        window.setFrame(frame, display: true)
    }

    override func mouseUp(with event: NSEvent) { resizing = .content }
}

final class FloatingWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

final class WindowState {
    let id: String
    var kind = "secondary"
    var url = ""
    var title = "Opale"
    var frameless = false
    var topmost = false
    var clickThrough = false
    var transparentBg = false
    var skipTaskbar = false
    var opacity: CGFloat = 1
    var unlockRegion: CGRect?           // fractions of the page, top-left origin
    var window: NSWindow!
    var page: WKWebView!
    var frameView: FrameView?
    init(id: String) { self.id = id }
}

// ----------------------------------------------------------------- bridge
final class NativeBridge: NSObject, WKScriptMessageHandler, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    weak var app: AppDelegate?
    private(set) var windows: [String: WindowState] = [:]
    private var sequence = 1
    private var pointerTimer: Timer?
    private var clipboardTimer: Timer?
    private var clipboardCount = 0
    private var sampler: NSColorSampler?
    private var pendingPick: (page: WKWebView, reqId: Any)?
    private var hotKeys: [EventHotKeyRef?] = []
    private(set) var webPanel: WKWebView?

    init(app: AppDelegate) {
        self.app = app
        super.init()
    }

    // ------------------------------------------------------------ messages
    private func send(_ page: WKWebView?, _ payload: [String: Any]) {
        guard let page = page,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        page.evaluateJavaScript("window.opaleNativeMessage && window.opaleNativeMessage(\(javaScriptString(json)))", completionHandler: nil)
    }

    private func ok(_ page: WKWebView, _ reqId: Any, _ extra: [String: Any] = [:]) {
        var payload = extra
        payload["reqId"] = reqId
        payload["ok"] = true
        send(page, payload)
    }

    private func fail(_ page: WKWebView, _ reqId: Any, _ message: String) {
        send(page, ["reqId": reqId, "ok": false, "error": message])
    }

    private func emitToMain(_ payload: [String: Any]) { send(app?.webView, payload) }

    private func emitToAll(_ payload: [String: Any]) {
        send(app?.webView, payload)
        for state in windows.values { send(state.page, payload) }
    }

    private func state(of page: WKWebView) -> WindowState? { windows.values.first { $0.page === page } }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        // Only Opale's own page, never a frame inside it, may drive the shell.
        guard let page = message.webView, let app = app, message.frameInfo.isMainFrame, app.isApp(page.url),
              let text = message.body as? String, let data = text.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let type = request["type"] as? String else { return }
        let reqId: Any = request["reqId"] ?? NSNull()

        switch type {
        case "bridge:hello":
            ok(page, reqId, ["windowId": state(of: page)?.id ?? "main", "capabilities": [
                "windows": true, "topmost": true, "opacity": true, "clickThrough": true, "transparentBg": true,
                "globalHotkeys": true, "clipboardMonitor": true, "screenPicker": true, "shellOpen": true,
                "webPanel": true, "filePicker": true]])
        case "window:open": openWindow(page, reqId, request)
        case "window:update": updateWindow(page, reqId, request)
        case "window:close":
            if let target = target(page, request) {
                ok(page, reqId)
                DispatchQueue.main.async { target.window.close() }
            } else if (request["id"] as? String) == "main" {
                ok(page, reqId); app.window.performClose(nil)
            } else { fail(page, reqId, "Fenêtre introuvable.") }
        case "window:focus":
            let window = target(page, request)?.window ?? app.window
            window?.deminiaturize(nil)
            window?.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            ok(page, reqId)
        case "window:list": ok(page, reqId, ["windows": [mainInfo()] + windows.values.map { info($0) }])
        case "window:startDrag": startDrag(page, reqId, request)
        case "window:unlockAll": unlockAll(); ok(page, reqId)
        case "clipboard:monitor":
            let enabled = request["enabled"] as? Bool ?? true
            monitorClipboard(enabled)
            ok(page, reqId, ["enabled": enabled])
        case "color:pick": pickColor(page, reqId, request)
        case "color:cancel": cancelPick(); ok(page, reqId)
        case "webpanel:open": openWebPanel(page, reqId, request)
        case "webpanel:bounds": placeWebPanel(request); ok(page, reqId)
        case "webpanel:navigate":
            guard let url = httpsURL(request["url"]) else { return fail(page, reqId, "Seules les URL https:// sont autorisées.") }
            webPanel?.load(URLRequest(url: url))
            ok(page, reqId)
        case "webpanel:action":
            switch request["action"] as? String {
            case "back": webPanel?.goBack()
            case "forward": webPanel?.goForward()
            case "reload": webPanel?.reload()
            case "stop": webPanel?.stopLoading()
            default: break
            }
            ok(page, reqId)
        case "webpanel:close": closeWebPanel(); ok(page, reqId)
        case "dialog:pickFile": pickPanel(page, reqId, request, folders: false)
        case "dialog:pickFolder": pickPanel(page, reqId, request, folders: true)
        case "shell:open": shellOpen(page, reqId, request)
        default: fail(page, reqId, "Commande inconnue : \(type)")
        }
    }

    // ------------------------------------------------------------- windows
    private func target(_ page: WKWebView, _ request: [String: Any]) -> WindowState? {
        let id = request["id"] as? String ?? "self"
        return id.isEmpty || id == "self" ? state(of: page) : windows[id]
    }

    private func number(_ value: Any?) -> CGFloat? {
        guard let value = (value as? NSNumber)?.doubleValue, value.isFinite else { return nil }
        return CGFloat(value)
    }

    /// Height of the primary screen: the page speaks in top-left coordinates.
    private var screenTop: CGFloat { NSScreen.screens.first?.frame.maxY ?? 0 }

    private func describe(_ window: NSWindow, _ extra: [String: Any]) -> [String: Any] {
        var result = extra
        result["x"] = Int(window.frame.minX)
        result["y"] = Int(screenTop - window.frame.maxY)
        result["w"] = Int(window.frame.width)
        result["h"] = Int(window.frame.height)
        return result
    }

    func info(_ state: WindowState) -> [String: Any] {
        describe(state.window, [
            "id": state.id, "kind": state.kind, "url": state.url, "title": state.title, "isMain": false,
            "topmost": state.topmost, "frameless": state.frameless, "clickThrough": state.clickThrough,
            "transparentBg": state.transparentBg, "skipTaskbar": state.skipTaskbar, "opacity": Double(state.opacity)])
    }

    private func mainInfo() -> [String: Any] {
        guard let app = app else { return [:] }
        return describe(app.window, [
            "id": "main", "kind": "main", "url": app.origin, "title": "Opale", "isMain": true, "topmost": false,
            "frameless": false, "clickThrough": false, "transparentBg": false, "skipTaskbar": false, "opacity": 1])
    }

    /// Keeps a window reachable: on a screen, and no larger than it.
    private func fit(_ frame: NSRect) -> NSRect {
        let screen = NSScreen.screens.first { $0.visibleFrame.intersects(frame) } ?? NSScreen.main
        guard let area = screen?.visibleFrame else { return frame }
        var result = frame
        result.size.width = min(max(160, frame.width), area.width)
        result.size.height = min(max(120, frame.height), area.height)
        result.origin.x = min(max(area.minX, result.minX), area.maxX - result.width)
        result.origin.y = min(max(area.minY, result.minY), area.maxY - result.height)
        return result
    }

    private func openWindow(_ caller: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        guard let app = app else { return }
        let raw = request["url"] as? String ?? ""
        let full = raw.hasPrefix("/") && !raw.hasPrefix("//") ? app.origin + raw : raw
        guard let url = URL(string: full), app.isApp(url) else { return fail(caller, reqId, "URL de fenêtre invalide (doit être relative à Opale).") }
        var id = request["id"] as? String ?? ""
        if id.isEmpty { id = "win-\(sequence)"; sequence += 1 }
        if id == "main" { return fail(caller, reqId, "Identifiant de fenêtre réservé.") }
        if let existing = windows[id] {
            existing.window.deminiaturize(nil)
            existing.window.makeKeyAndOrderFront(nil)
            return ok(caller, reqId, ["id": id, "reused": true])
        }

        let state = WindowState(id: id)
        state.kind = request["kind"] as? String ?? "secondary"
        state.url = full
        state.title = request["title"] as? String ?? "Opale"
        state.frameless = request["frameless"] as? Bool ?? false
        state.topmost = request["topmost"] as? Bool ?? false
        state.clickThrough = request["clickThrough"] as? Bool ?? false
        state.transparentBg = request["transparentBg"] as? Bool ?? false
        state.skipTaskbar = request["skipTaskbar"] as? Bool ?? false
        state.opacity = min(1, max(0.05, number(request["opacity"]) ?? 1))

        let width = number(request["w"]) ?? 900, height = number(request["h"]) ?? 650
        var frame = NSRect(x: app.window.frame.midX - width / 2, y: app.window.frame.midY - height / 2, width: width, height: height)
        if let x = number(request["x"]), let y = number(request["y"]) { frame.origin = NSPoint(x: x, y: screenTop - y - height) }
        frame = fit(frame)

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = WKWebsiteDataStore.default()
        if environment("OPALE_DEVTOOLS") != nil { configuration.preferences.setValue(true, forKey: "developerExtrasEnabled") }
        configuration.userContentController.add(self, name: "opaleBridge")
        state.page = WKWebView(frame: NSRect(origin: .zero, size: frame.size), configuration: configuration)
        state.page.navigationDelegate = app
        state.page.uiDelegate = self
        state.page.underPageBackgroundColor = pageBackground

        if state.frameless {
            state.window = FloatingWindow(contentRect: frame, styleMask: [.borderless, .resizable, .miniaturizable], backing: .buffered, defer: false)
            let view = FrameView(frame: NSRect(origin: .zero, size: frame.size))
            view.isReference = state.kind == "pureref"
            if let text = request["frameColor"] as? String, let color = hexColor(text) { view.color = color }
            view.page = state.page
            view.addSubview(state.page)
            state.window.contentView = view
            state.window.hasShadow = true
            state.frameView = view
            view.needsLayout = true
        } else {
            state.window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
            state.page.autoresizingMask = [.width, .height]
            state.window.contentView = state.page
            state.window.setFrame(frame, display: false)
        }
        state.window.title = state.title
        state.window.minSize = NSSize(width: 240, height: 180)
        state.window.isReleasedWhenClosed = false
        state.window.delegate = self
        windows[id] = state
        apply(state)
        state.window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        state.page.load(URLRequest(url: url))
        ok(caller, reqId, ["id": id, "window": info(state)])
    }

    private func apply(_ state: WindowState) {
        guard let window = state.window else { return }
        window.level = state.topmost ? .floating : .normal
        window.collectionBehavior = state.topmost ? [.fullScreenAuxiliary] : []
        window.alphaValue = state.opacity
        window.isExcludedFromWindowsMenu = state.skipTaskbar
        window.isOpaque = !state.transparentBg
        window.backgroundColor = state.transparentBg ? .clear : pageBackground
        state.page.setValue(!state.transparentBg, forKey: "drawsBackground")
        state.frameView?.transparent = state.transparentBg
        state.frameView?.needsDisplay = true
        if !state.clickThrough { window.ignoresMouseEvents = false }
        watchPointer()
    }

    private func updateWindow(_ caller: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        guard let state = target(caller, request) else {
            // The main window has no floating attributes to change.
            if state(of: caller) == nil { return ok(caller, reqId, ["window": mainInfo()]) }
            return fail(caller, reqId, "Fenêtre introuvable.")
        }
        if let title = request["title"] as? String { state.title = title; state.window.title = title }
        if let value = request["topmost"] as? Bool { state.topmost = value }
        if let value = request["clickThrough"] as? Bool { state.clickThrough = value }
        if let value = request["transparentBg"] as? Bool { state.transparentBg = value }
        if let value = request["skipTaskbar"] as? Bool { state.skipTaskbar = value }
        if let value = number(request["opacity"]) { state.opacity = min(1, max(0.05, value)) }
        if let text = request["frameColor"] as? String, let color = hexColor(text) { state.frameView?.color = color }
        if request.keys.contains("unlockRegion") {
            state.unlockRegion = nil
            if let region = request["unlockRegion"] as? [String: Any], let x = number(region["x"]), let y = number(region["y"]),
               let width = number(region["width"]), let height = number(region["height"]), width > 0, height > 0 {
                state.unlockRegion = CGRect(x: x, y: y, width: width, height: height)
            }
        }
        if ["x", "y", "w", "h"].contains(where: { request[$0] != nil }) {
            var frame = state.window.frame
            let width = number(request["w"]) ?? frame.width, height = number(request["h"]) ?? frame.height
            let x = number(request["x"]) ?? frame.minX
            let y = number(request["y"]) ?? screenTop - frame.maxY
            frame = NSRect(x: x, y: screenTop - y - height, width: width, height: height)
            state.window.setFrame(fit(frame), display: true)
        }
        if let visible = request["visible"] as? Bool {
            if visible { state.window.orderFront(nil) } else { state.window.orderOut(nil) }
        }
        apply(state)
        ok(caller, reqId, ["window": info(state)])
    }

    private func startDrag(_ caller: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        let window = target(caller, request)?.window ?? app?.window
        guard NSEvent.pressedMouseButtons & 1 == 1, let dragged = window,
              let event = NSEvent.mouseEvent(with: .leftMouseDown, location: dragged.mouseLocationOutsideOfEventStream,
                                             modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                             windowNumber: dragged.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)
        else { return ok(caller, reqId, ["ignored": true]) }
        ok(caller, reqId)
        dragged.performDrag(with: event)
    }

    // Click-through: the window ignores the mouse, except over its frame and
    // over the unlock badge. Polled only while such a window exists.
    private func watchPointer() {
        let needed = windows.values.contains { $0.clickThrough }
        if needed && pointerTimer == nil {
            pointerTimer = Timer.scheduledTimer(withTimeInterval: 0.06, repeats: true) { [weak self] _ in self?.trackPointer() }
        } else if !needed {
            pointerTimer?.invalidate()
            pointerTimer = nil
        }
    }

    private func trackPointer() {
        let mouse = NSEvent.mouseLocation
        for state in windows.values where state.clickThrough {
            guard let window = state.window else { continue }
            var wanted = false
            if window.frame.contains(mouse) {
                let inWindow = window.convertPoint(fromScreen: mouse)
                if let frame = state.frameView, state.kind == "pureref", frame.zone(at: frame.convert(inWindow, from: nil)) != .content { wanted = true }
                if let region = state.unlockRegion {
                    let point = state.page.convert(inWindow, from: nil)
                    let size = state.page.bounds.size
                    let y = state.page.isFlipped ? point.y : size.height - point.y
                    if size.width > 0, size.height > 0, region.contains(CGPoint(x: point.x / size.width, y: y / size.height)) { wanted = true }
                }
            }
            let dragging = !window.ignoresMouseEvents && NSEvent.pressedMouseButtons != 0
            window.ignoresMouseEvents = !(wanted || dragging)
        }
    }

    func unlockAll() {
        for state in windows.values {
            state.clickThrough = false
            state.window.ignoresMouseEvents = false
        }
        watchPointer()
        emitToAll(["event": "window:unlocked-all"])
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow,
              let state = windows.values.first(where: { $0.window === window }) else { return }
        windows.removeValue(forKey: state.id)
        state.page.configuration.userContentController.removeScriptMessageHandler(forName: "opaleBridge")
        state.page.stopLoading()
        watchPointer()
        emitToMain(["event": "window:closed", "id": state.id])
    }

    func closeAll() {
        for state in Array(windows.values) { state.window.close() }
        closeWebPanel()
    }

    func isFloating(_ window: NSWindow?) -> Bool { windows.values.contains { $0.window === window } }

    // Page dialogs and pop-ups of the floating windows.
    func webViewDidClose(_ webView: WKWebView) { state(of: webView)?.window.close() }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if webView === webPanel {
            if let url = navigationAction.request.url, url.scheme == "https" { webView.load(URLRequest(url: url)) }
        } else if let app = app, !app.isApp(navigationAction.request.url) {
            app.openExternally(navigationAction.request.url)
        }
        return nil
    }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.runModal()
        completionHandler()
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Annuler")
        completionHandler(alert.runModal() == .alertFirstButtonReturn)
    }
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        completionHandler(panel.runModal() == .OK ? panel.urls : nil)
    }

    // ----------------------------------------------------------- eyedropper
    /// The system colour sampler (no screen-recording permission needed). It
    /// cannot host a button of its own, so a click that lands on the page's
    /// red « Annuler » button cancels instead of picking its colour.
    private func pickColor(_ page: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        cancelPick()
        pendingPick = (page, reqId)
        var cancel: NSRect?
        if let rect = request["cancelRect"] as? [String: Any], let x = number(rect["x"]), let y = number(rect["y"]),
           let width = number(rect["width"]), let height = number(rect["height"]), let window = page.window {
            let size = page.bounds.size
            var local = NSRect(x: x * size.width, y: y * size.height, width: width * size.width, height: height * size.height)
            if !page.isFlipped { local.origin.y = size.height - local.maxY }
            cancel = window.convertToScreen(page.convert(local, to: nil))
        }
        let sampler = NSColorSampler()
        self.sampler = sampler
        sampler.show { [weak self] color in
            guard let self = self, self.sampler === sampler, let pending = self.pendingPick else { return }
            self.pendingPick = nil
            self.sampler = nil
            let cancelled = cancel?.contains(NSEvent.mouseLocation) ?? false
            guard !cancelled, let rgb = color?.usingColorSpace(.sRGB) else {
                return self.send(pending.page, ["reqId": pending.reqId, "ok": false, "cancelled": true])
            }
            let r = Int((rgb.redComponent * 255).rounded()), g = Int((rgb.greenComponent * 255).rounded()), b = Int((rgb.blueComponent * 255).rounded())
            self.ok(pending.page, pending.reqId, ["hex": String(format: "#%02X%02X%02X", r, g, b), "r": r, "g": g, "b": b])
        }
    }

    private func cancelPick() {
        guard let pending = pendingPick else { return }
        pendingPick = nil
        sampler = nil
        send(pending.page, ["reqId": pending.reqId, "ok": false, "cancelled": true])
    }

    // ------------------------------------------------------------ clipboard
    private func monitorClipboard(_ enabled: Bool) {
        clipboardTimer?.invalidate()
        clipboardTimer = nil
        guard enabled else { return }
        clipboardCount = NSPasteboard.general.changeCount
        clipboardTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.readClipboard() }
        clipboardTimer?.tolerance = 0.4
    }

    private func readClipboard() {
        let board = NSPasteboard.general
        guard board.changeCount != clipboardCount else { return }
        clipboardCount = board.changeCount
        // Password managers mark what must not be recorded.
        let hidden = ["org.nspasteboard.ConcealedType", "org.nspasteboard.TransientType", "org.nspasteboard.AutoGeneratedType"]
        if (board.types ?? []).contains(where: { hidden.contains($0.rawValue) }) { return }
        if let text = board.string(forType: .string), !text.isEmpty {
            emitToMain(["event": "clipboard:update", "kind": "text", "text": String(text.prefix(262144))])
        } else if board.availableType(from: [.png, .tiff]) != nil {
            emitToMain(["event": "clipboard:update", "kind": "image-available"])
        }
    }

    // -------------------------------------------------------- global keys
    /// ⌃⌥N, ⌃⌥T, ⌃⌥C, ⌃⌥D: the Carbon registration needs no accessibility permission.
    func registerHotKeys() {
        let actions = ["floating-note:new", "pureref:unlock-all", "color:pick", "dropzone:toggle"]
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, event, data -> OSStatus in
            var id = EventHotKeyID()
            GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                              MemoryLayout<EventHotKeyID>.size, nil, &id)
            if let data = data {
                Unmanaged<NativeBridge>.fromOpaque(data).takeUnretainedValue().hotKey(Int(id.id))
            }
            return noErr
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), nil)
        let codes = [kVK_ANSI_N, kVK_ANSI_T, kVK_ANSI_C, kVK_ANSI_D]
        for index in actions.indices {
            var reference: EventHotKeyRef?
            RegisterEventHotKey(UInt32(codes[index]), UInt32(controlKey | optionKey), EventHotKeyID(signature: OSType(0x4f50414c), id: UInt32(index)),
                                GetApplicationEventTarget(), 0, &reference)
            hotKeys.append(reference)
        }
    }

    func hotKey(_ index: Int) {
        let actions = ["floating-note:new", "pureref:unlock-all", "color:pick", "dropzone:toggle"]
        guard actions.indices.contains(index) else { return }
        if index == 1 { unlockAll() }
        emitToMain(["event": "hotkey:triggered", "action": actions[index]])
    }

    // ------------------------------------------------------------ web panel
    private func httpsURL(_ value: Any?) -> URL? {
        guard let text = value as? String, let url = URL(string: text), url.scheme?.lowercased() == "https" else { return nil }
        return url
    }

    private func openWebPanel(_ page: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        guard let app = app, let url = httpsURL(request["url"]) else { return fail(page, reqId, "Seules les URL https:// sont autorisées.") }
        if webPanel == nil {
            let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
            view.navigationDelegate = self
            view.uiDelegate = self
            app.window.contentView?.addSubview(view)
            webPanel = view
        }
        placeWebPanel(request)
        webPanel?.isHidden = false
        webPanel?.load(URLRequest(url: url))
        ok(page, reqId)
    }

    private func placeWebPanel(_ request: [String: Any]) {
        guard let panel = webPanel, let app = app, let container = panel.superview else { return }
        let bounds = request["bounds"] as? [String: Any] ?? request
        if let x = number(bounds["x"]), let y = number(bounds["y"]), let width = number(bounds["w"]), let height = number(bounds["h"]) {
            var rect = NSRect(x: x, y: y, width: max(0, width), height: max(0, height))
            if !app.webView.isFlipped { rect.origin.y = app.webView.bounds.height - rect.maxY }
            panel.frame = container.convert(rect, from: app.webView)
        }
        if let visible = request["visible"] as? Bool { panel.isHidden = !visible }
    }

    private func closeWebPanel() {
        webPanel?.stopLoading()
        webPanel?.removeFromSuperview()
        webPanel = nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let scheme = navigationAction.request.url?.scheme?.lowercased() ?? ""
        decisionHandler(["https", "about", "blob", "data"].contains(scheme) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        emitToMain(["event": "webpanel:navigated", "url": webView.url?.absoluteString ?? "", "title": webView.title ?? ""])
    }

    // ------------------------------------------------------ panels and open
    private func pickPanel(_ page: WKWebView, _ reqId: Any, _ request: [String: Any], folders: Bool) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = !folders
        panel.canChooseDirectories = folders
        panel.canCreateDirectories = folders
        panel.allowsMultipleSelection = !folders && (request["multiple"] as? Bool ?? false)
        if let title = request["title"] as? String { panel.message = title }
        if !folders, let filters = request["filters"] as? [[String: Any]] {
            let extensions = filters.flatMap { $0["extensions"] as? [String] ?? [] }
            let types = extensions.compactMap { UTType(filenameExtension: $0) }
            if !types.isEmpty && !extensions.contains("*") { panel.allowedContentTypes = types }
        }
        let done: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            let paths = response == .OK ? panel.urls.map { $0.path } : []
            guard let first = paths.first else { self?.ok(page, reqId, ["cancelled": true, "paths": [String]()]); return }
            self?.ok(page, reqId, ["cancelled": false, "path": first, "paths": paths])
        }
        if let window = page.window { panel.beginSheetModal(for: window, completionHandler: done) } else { done(panel.runModal()) }
    }

    /// Opens a web address, a folder or a document — never something that runs.
    private func shellOpen(_ page: WKWebView, _ reqId: Any, _ request: [String: Any]) {
        guard let target = (request["target"] ?? request["path"] ?? request["url"]) as? String, !target.isEmpty else {
            return fail(page, reqId, "Cible manquante.")
        }
        let lower = target.lowercased()
        if lower.hasPrefix("http://") || lower.hasPrefix("https://") {
            guard let url = URL(string: target), NSWorkspace.shared.open(url) else { return fail(page, reqId, "Impossible d'ouvrir la cible.") }
            return ok(page, reqId)
        }
        guard target.hasPrefix("/") else { return fail(page, reqId, "Chemin absolu local requis.") }
        let url = URL(fileURLWithPath: target).standardizedFileURL.resolvingSymlinksInPath()
        var directory: ObjCBool = false
        guard FileManager.default.fileExists(atPath: url.path, isDirectory: &directory) else { return fail(page, reqId, "Cible introuvable.") }
        let blocked = ["app", "command", "sh", "zsh", "bash", "tool", "pkg", "mpkg", "scpt", "applescript", "workflow", "terminal", "jar", "py", "js"]
        let kind = url.pathExtension.lowercased()
        if blocked.contains(kind) || (!directory.boolValue && FileManager.default.isExecutableFile(atPath: url.path)) {
            return fail(page, reqId, "Ouverture d’un programme non autorisée.")
        }
        guard NSWorkspace.shared.open(url) else { return fail(page, reqId, "Impossible d'ouvrir la cible.") }
        ok(page, reqId)
    }

#if SELFTEST
    /// Build-machine check: the frame zones of the reference window, whether its
    /// page is there, and a picture of it.
    func probe(picture: String, done: @escaping ([String: Any]) -> Void) {
        guard let state = windows.values.first(where: { $0.kind == "pureref" }), let view = state.frameView else { return done([:]) }
        view.layoutSubtreeIfNeeded()
        let w = view.bounds.width, h = view.bounds.height
        let points: [String: NSPoint] = [
            "top": NSPoint(x: w / 2, y: 1), "band": NSPoint(x: w / 2, y: 20), "topLeft": NSPoint(x: 2, y: 2),
            "left": NSPoint(x: 2, y: h / 2), "right": NSPoint(x: w - 2, y: h / 2), "bottom": NSPoint(x: w / 2, y: h - 2),
            "bottomLeft": NSPoint(x: 2, y: h - 2), "bottomRight": NSPoint(x: w - 2, y: h - 2), "content": NSPoint(x: w / 2, y: h / 2),
        ]
        var report: [String: Any] = ["zones": points.mapValues { view.zone(at: $0).rawValue }, "level": state.window.level.rawValue]
        state.page.evaluateJavaScript("!!document.querySelector('.pureref-shell')") { found, _ in
            report["page"] = (found as? Bool) ?? false
            state.page.takeSnapshot(with: nil) { image, _ in
                let canvas = NSImage(size: view.bounds.size)
                canvas.lockFocus()
                if let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
                    view.cacheDisplay(in: view.bounds, to: bitmap)
                    bitmap.draw(in: NSRect(origin: .zero, size: view.bounds.size))
                }
                image?.draw(in: NSRect(x: referenceEdge, y: referenceEdge, width: state.page.frame.width, height: state.page.frame.height))
                canvas.unlockFocus()
                if let tiff = canvas.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
                    try? png.write(to: URL(fileURLWithPath: picture))
                }
                done(report)
            }
        }
    }
#endif
}

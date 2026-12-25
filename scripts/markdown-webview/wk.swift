// An offscreen WKWebView (the macOS app's engine) that loads one page and
// writes `window.__out` to a file once the page has set it.
// Usage: wk <page.html> <out.json>   (built and run by run.mjs)
import Cocoa
import WebKit

let args = CommandLine.arguments
let page = URL(fileURLWithPath: args[1]).absoluteURL
let outPath = args[2]

final class Runner: NSObject, WKNavigationDelegate {
  let web: WKWebView
  var tries = 0
  init(_ web: WKWebView) { self.web = web }
  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { poll() }
  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail("\(error)") }
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    fail("\(error)")
  }
  func fail(_ s: String) {
    FileHandle.standardError.write(s.data(using: .utf8)!)
    exit(1)
  }
  func poll() {
    web.evaluateJavaScript("window.__out || null") { value, error in
      if let s = value as? String {
        try! s.write(toFile: outPath, atomically: true, encoding: .utf8)
        exit(0)
      }
      self.tries += 1
      if self.tries > 600 { self.fail("no result: \(String(describing: error))") }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.poll() }
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 900, height: 700), configuration: WKWebViewConfiguration())
let window = NSWindow(
  contentRect: NSRect(x: -3000, y: -3000, width: 900, height: 700), styleMask: [.borderless], backing: .buffered,
  defer: false)
window.contentView = web
window.orderBack(nil)
let runner = Runner(web)
web.navigationDelegate = runner
web.loadFileURL(page, allowingReadAccessTo: page.deletingLastPathComponent())
app.run()

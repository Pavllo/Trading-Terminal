// Only in test builds ("node mac/build.mjs --check"): runs a script in the page, and saves what it returns and a picture after each step.
// The script is split by lines like "//// name 2.5", where the number is how many seconds to wait afterwards.
#if CHECK
import Cocoa
import WebKit

enum Check {
  private static let env = ProcessInfo.processInfo.environment
  private static let out = URL(fileURLWithPath: env["PULSE_CHECK_OUT"] ?? NSTemporaryDirectory(), isDirectory: true)
  private static func say(_ text: String) { FileHandle.standardOutput.write((text + "\n").data(using: .utf8)!) }

  /// Saved files go to the folder of the check instead of asking for a place.
  static func took(_ file: URL) -> Bool {
    guard env["PULSE_CHECK"] != nil else { return false }
    let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int) ?? -1
    let target = out.appendingPathComponent(file.lastPathComponent)
    try? FileManager.default.removeItem(at: target)
    try? FileManager.default.moveItem(at: file, to: target)
    say("saved file: \(file.lastPathComponent), \(size) bytes")
    return true
  }

  static func run(_ page: Page) {
    guard let path = env["PULSE_CHECK"], let script = try? String(contentsOfFile: path, encoding: .utf8) else { return }
    var steps: [(name: String, wait: Double, code: String)] = []
    for line in script.components(separatedBy: "\n") {
      if line.hasPrefix("//// ") {
        let words = line.dropFirst(5).split(separator: " ")
        steps.append((String(words[0]), words.count > 1 ? Double(words[1]) ?? 1 : 1, ""))
      } else if !steps.isEmpty { steps[steps.count - 1].code += line + "\n" }
    }
    func next(_ i: Int) {
      guard i < steps.count else { say("DONE"); return NSApp.terminate(nil) }
      let step = steps[i]
      if step.name == "hide" { page.window.orderOut(nil) }
      if step.name == "show" { page.show() }
      page.web.callAsyncJavaScript(step.code, arguments: [:], in: nil, in: .page) { result in
        switch result {
        case .success(let value): say("\(step.name): \(value)")
        case .failure(let error): say("\(step.name) FAILED: \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error.localizedDescription)")
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + step.wait) {
          page.web.takeSnapshot(with: nil) { image, _ in
            if let tiff = image?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
              try? png.write(to: out.appendingPathComponent("\(step.name).png"))
            }
            next(i + 1)
          }
        }
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3) { next(0) }
  }
}
#endif

/* A block comment /* with nesting */ inside. */
#if os(macOS)
import AppKit
typealias PlatformColor = NSColor
#elseif canImport(UIKit)
import UIKit
typealias PlatformColor = UIColor
#else
struct PlatformColor {}
#endif

@available(iOS 17, macOS 14, *)
struct Theme {
    static let accent = "blue"
}

func log(_ message: String, file: String = #file, line: Int = #line) {
    #if DEBUG
    print("[\(file):\(line)] \(message)")
    #endif
}

@discardableResult
func compute() -> Int { 42 }

extension Int {
    var isPrime: Bool {
        guard self > 1 else { return false }
        return !(2..<self).contains { self % $0 == 0 }
    }
}
log("\(7.isPrime)")

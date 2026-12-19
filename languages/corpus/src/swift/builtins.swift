import Foundation

struct A {
    init(_ value: Any) {}
}

final class Probe: NSObject {
    @objc func run() {}

    func check() {
        if #available(iOS 15, macOS 12, *) {
            run()
        }
        let action = #selector(Probe.run)
        let path = #keyPath(Probe.description)
        print(action, path)
    }
}

#if arch(arm64) && targetEnvironment(simulator)
let platform = "sim"
#elseif swift(>=5.9) || compiler(>=5.9)
let platform = "modern"
#else
let platform = "other"
#endif

@available(*, deprecated, message: "use B")
func legacy(foo: Any) -> Any {
    return foo as! Int
}

struct Wrapped {
    @A(legacy as B) var value = 0
}

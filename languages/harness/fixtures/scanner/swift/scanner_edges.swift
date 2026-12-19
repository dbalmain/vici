/* leading /* nested */ comment */
infix operator <~>: AdditionPrecedence
infix operator •: MultiplicationPrecedence
postfix operator ^^
prefix operator ..<<

func <~> (a: Int, b: Int) -> Int { a &+ b }
func • (a: Int, b: Int) -> Int { a * b }

let raw1 = #"one \#(raw0) two"#
let raw2 = ##"has "# inside and \##(raw1) here"##
let raw3 = #"slash \\ and \"# end"#
let raw4 = #"""
    multi \#(raw1)
    """#
let a = [1, 2, 3]
    .map { $0 * 2 }
    .filter { $0 > 2 }
let b = a.first
    ?? 0
let c = a.isEmpty
    || a.count > 3
    && true
let d: Int?? = 5
let e = d!
let f = try! JSONSerialization.data(withJSONObject: [:])
let g = d as? Int
let h = d as! Int?
let i = 1 + 2 - 3
let j = 1 +2
let k = -j
let l = Array<Int>()
let m = 2 <~> 3 • 4
let n = (k == j) != false
// a line comment
/* a block comment after a newline */
let o = 1; let p = 2;
func q() throws -> Int { 1 }
func r(_ f: () throws -> Int) rethrows -> Int { try f() }
func s() async throws -> Int { 1 }
switch o {
case 1: break
default: break
}
func t<T>(_ x: T) where T: Equatable {}
if o > 0 {
} else {
}
do {
    _ = try q()
} catch {
}
#if DEBUG
let u = 1
#elseif TEST
let u = 2
#else
let u = 3
#endif
struct V {
    #if os(iOS)
    var w = 1
    #endif
}
let x = #file
let y = #selector(V.init)
let z = o
    .description
let aa = o as Int
let ab = o
    as Any
let ac = 1 as
    Double

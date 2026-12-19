let name = "Swift"
let greeting = "Hello, \(name)! Tab:\t quote:\" unicode:\u{1F600}"
let multiline = """
    Multi-line string with \(name)
      keeps indentation
    and "quotes"
    """
let raw = #"A raw string with \n and "quotes" and \#(name)"#
let rawMulti = ##"""
    Raw multi-line with # and \#(name) staying literal
    """##
let regex = /[a-z]+(\d+)/
let chars: [Character] = ["a", "b"]
print(greeting, multiline, raw, rawMulti, chars, name.count)
if let match = "abc123".firstMatch(of: regex) {
    print(match.1)
}

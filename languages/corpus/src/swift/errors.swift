enum ParseError: Error, CustomStringConvertible {
    case empty
    case invalid(String)

    var description: String {
        switch self {
        case .empty: "empty input"
        case .invalid(let text): "invalid: \(text)"
        }
    }
}

func parse(_ text: String) throws(ParseError) -> Int {
    guard !text.isEmpty else { throw .empty }
    guard let value = Int(text) else { throw .invalid(text) }
    return value
}

for input in ["42", "", "x"] {
    do {
        let value = try parse(input)
        print(value)
    } catch .empty {
        print("nothing")
    } catch {
        print("error: \(error)")
    }
}

func run() -> Result<Int, ParseError> {
    defer { print("finished") }
    precondition(true, "never fails")
    return Result { try parse("7") }
}

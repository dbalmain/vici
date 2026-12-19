enum Direction: String, CaseIterable {
    case north, south, east, west

    var opposite: Direction {
        switch self {
        case .north: return .south
        case .south: return .north
        case .east: return .west
        case .west: return .east
        }
    }
}

indirect enum Expr {
    case number(Int)
    case add(Expr, Expr)
    case multiply(Expr, Expr)

    func evaluate() -> Int {
        switch self {
        case let .number(value):
            return value
        case let .add(lhs, rhs):
            return lhs.evaluate() + rhs.evaluate()
        case .multiply(let lhs, let rhs):
            return lhs.evaluate() * rhs.evaluate()
        }
    }
}

enum NetworkError: Error {
    case timeout(seconds: Double)
    case badStatus(code: Int)
}

let e = Expr.add(.number(2), .multiply(.number(3), .number(4)))
print(e.evaluate(), Direction.allCases.map(\.rawValue))

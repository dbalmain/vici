infix operator **: MultiplicationPrecedence
prefix operator √

func ** (base: Double, power: Double) -> Double {
    pow(base, power)
}

prefix func √ (value: Double) -> Double {
    value.squareRoot()
}

struct Vector: Equatable {
    var x, y: Double

    static func + (lhs: Vector, rhs: Vector) -> Vector {
        Vector(x: lhs.x + rhs.x, y: lhs.y + rhs.y)
    }

    static prefix func - (v: Vector) -> Vector {
        Vector(x: -v.x, y: -v.y)
    }

    static func += (lhs: inout Vector, rhs: Vector) {
        lhs = lhs + rhs
    }
}

var v = Vector(x: 1, y: 2)
v += -Vector(x: 0.5, y: 0.5)
let bits = (0b1010 & 0xF) | (0o7 << 2) ^ ~1
let range = 1...5
let halfOpen = 0..<3
let isEqual = v == Vector(x: 0.5, y: 1.5) && !(bits != 0)
print(2 ** 10, √16, v, bits, range, halfOpen, isEqual, 1_000_000)
